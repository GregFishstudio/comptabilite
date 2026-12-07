// Pont Kywe : petit serveur HTTP local (127.0.0.1 seulement) par lequel l'app Kywe
// (Windows) demande à Fish de chercher des contacts, préparer des devis / factures /
// achats en brouillon, lister des documents…
//
// - Le serveur ne fait que transmettre : la demande part vers l'interface (événement
//   « kywe-appel »), qui l'exécute avec la vraie logique de Fish (store.js) et renvoie
//   la réponse par la commande `kywe_reponse`. Rien n'est dupliqué ici.
// - Accès protégé par un jeton aléatoire, réécrit à chaque démarrage dans
//   <données de l'app>/kywe_pont.json (port + jeton). Seul un programme de la même
//   session utilisateur peut le lire.
// - Les requêtes venant d'un navigateur (en-tête Origin) sont refusées.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager};

const FICHIER: &str = "kywe_pont.json";
const PORTS: std::ops::Range<u16> = 47820..47830;
const CORPS_MAX: usize = 2 * 1024 * 1024;
const DELAI_REPONSE: Duration = Duration::from_secs(30);

#[derive(Default)]
pub struct Pont {
    attentes: Mutex<HashMap<u64, Sender<String>>>,
    suivant: AtomicU64,
}

#[derive(Clone, serde::Serialize)]
struct Appel {
    id: u64,
    outil: String,
    args: serde_json::Value,
    // « local » (IA locale de Kywe) ou « en_ligne » ; vide avec un ancien Kywe
    source: String,
}

// Réponse de l'interface à un appel (résultat JSON sous forme de texte).
#[tauri::command]
pub fn kywe_reponse(id: u64, resultat: String, pont: tauri::State<'_, Arc<Pont>>) {
    if let Some(tx) = pont.attentes.lock().unwrap().remove(&id) {
        let _ = tx.send(resultat);
    }
}

fn jeton() -> Result<String, String> {
    let mut octets = [0u8; 32];
    getrandom::getrandom(&mut octets).map_err(|e| e.to_string())?;
    Ok(octets.iter().map(|o| format!("{o:02x}")).collect())
}

// Fichier lisible par l'utilisateur seulement (il contient le jeton).
fn ecrire_prive(chemin: &std::path::Path, contenu: &str) -> std::io::Result<()> {
    let _ = std::fs::remove_file(chemin);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(chemin)?.write_all(contenu.as_bytes())
}

pub fn demarrer(app: &AppHandle, pont: Arc<Pont>) {
    let listener = PORTS
        .clone()
        .find_map(|p| TcpListener::bind(("127.0.0.1", p)).ok())
        .or_else(|| TcpListener::bind(("127.0.0.1", 0)).ok());
    let Some(listener) = listener else {
        eprintln!("Pont Kywe : aucun port local disponible");
        return;
    };
    let port = match listener.local_addr() {
        Ok(a) => a.port(),
        Err(_) => return,
    };
    let jeton = match jeton() {
        Ok(j) => j,
        Err(e) => {
            eprintln!("Pont Kywe : jeton impossible : {e}");
            return;
        }
    };

    // Fichier de découverte lu par Kywe.
    match app.path().app_local_data_dir() {
        Ok(dossier) => {
            let _ = std::fs::create_dir_all(&dossier);
            let contenu = serde_json::json!({
                "app": "Fish",
                "version": 1,
                "port": port,
                "jeton": jeton,
                "pid": std::process::id(),
            });
            if let Err(e) = ecrire_prive(&dossier.join(FICHIER), &contenu.to_string()) {
                eprintln!("Pont Kywe : écriture de {FICHIER} impossible : {e}");
                return;
            }
        }
        Err(e) => {
            eprintln!("Pont Kywe : dossier de données introuvable : {e}");
            return;
        }
    }

    let app = app.clone();
    std::thread::spawn(move || {
        for flux in listener.incoming().flatten() {
            let (app, pont, jeton) = (app.clone(), pont.clone(), jeton.clone());
            std::thread::spawn(move || {
                let _ = traiter(flux, &app, &pont, &jeton);
            });
        }
    });
}

// Supprime le fichier de découverte à la fermeture de Fish.
pub fn arreter(app: &AppHandle) {
    if let Ok(dossier) = app.path().app_local_data_dir() {
        let _ = std::fs::remove_file(dossier.join(FICHIER));
    }
}

fn repondre(flux: &mut TcpStream, status: u16, corps: &str) -> std::io::Result<()> {
    let raison = match status {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        413 => "Payload Too Large",
        _ => "Error",
    };
    write!(
        flux,
        "HTTP/1.1 {status} {raison}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{corps}",
        corps.len()
    )?;
    flux.flush()
}

fn erreur(flux: &mut TcpStream, status: u16, message: &str) -> std::io::Result<()> {
    repondre(flux, status, &serde_json::json!({ "ok": false, "erreur": message }).to_string())
}

// Comparaison en temps constant (le jeton ne fuit pas par la durée de la réponse).
fn egal(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn traiter(mut flux: TcpStream, app: &AppHandle, pont: &Pont, jeton: &str) -> std::io::Result<()> {
    flux.set_read_timeout(Some(Duration::from_secs(10)))?;
    let mut lecteur = BufReader::new(flux.try_clone()?);

    let mut premiere = String::new();
    lecteur.read_line(&mut premiere)?;
    let mut parties = premiere.split_whitespace();
    let methode = parties.next().unwrap_or("").to_string();
    let chemin = parties.next().unwrap_or("").to_string();

    let mut longueur = 0usize;
    let mut autorisation = String::new();
    let mut origine = false;
    loop {
        let mut ligne = String::new();
        if lecteur.read_line(&mut ligne)? == 0 {
            break;
        }
        let ligne = ligne.trim_end();
        if ligne.is_empty() {
            break;
        }
        if let Some((nom, valeur)) = ligne.split_once(':') {
            let valeur = valeur.trim();
            match nom.trim().to_ascii_lowercase().as_str() {
                "content-length" => longueur = valeur.parse().unwrap_or(0),
                "authorization" => autorisation = valeur.to_string(),
                "origin" => origine = true,
                _ => {}
            }
        }
    }

    if origine {
        return erreur(&mut flux, 403, "Requêtes de navigateur refusées.");
    }
    let attendu = format!("Bearer {jeton}");
    if !egal(&autorisation, &attendu) {
        return erreur(&mut flux, 401, "Jeton invalide.");
    }
    if methode != "POST" || chemin != "/v1/outil" {
        return erreur(&mut flux, 404, "Route inconnue.");
    }
    if longueur > CORPS_MAX {
        return erreur(&mut flux, 413, "Demande trop grande.");
    }

    let mut corps = vec![0u8; longueur];
    lecteur.read_exact(&mut corps)?;
    let demande: serde_json::Value = match serde_json::from_slice(&corps) {
        Ok(v) => v,
        Err(_) => return erreur(&mut flux, 400, "JSON invalide."),
    };
    let outil = demande.get("outil").and_then(|v| v.as_str()).unwrap_or("").to_string();
    if outil.is_empty() {
        return erreur(&mut flux, 400, "Outil manquant.");
    }
    let args = demande.get("args").cloned().unwrap_or(serde_json::json!({}));

    let source = demande.get("source").and_then(|v| v.as_str()).unwrap_or("").to_string();

    // Transmission à l'interface, puis attente de sa réponse.
    let id = pont.suivant.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = channel();
    pont.attentes.lock().unwrap().insert(id, tx);
    if app.emit("kywe-appel", Appel { id, outil, args, source }).is_err() {
        pont.attentes.lock().unwrap().remove(&id);
        return erreur(&mut flux, 500, "Fish n'a pas pu transmettre la demande.");
    }
    match rx.recv_timeout(DELAI_REPONSE) {
        Ok(resultat) => repondre(&mut flux, 200, &resultat),
        Err(_) => {
            pont.attentes.lock().unwrap().remove(&id);
            erreur(&mut flux, 500, "Fish n'a pas répondu (fenêtre en cours de chargement ?).")
        }
    }
}
