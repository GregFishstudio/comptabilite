// IA locale : Fish utilise le modèle de l'app Kywe installée sur le même PC.
// Kywe écrit son port et un jeton dans <config>/Kywe/kywe_ia.json ; la demande part
// vers 127.0.0.1 uniquement, sans proxy ni redirection : rien ne peut sortir du PC.

use std::path::PathBuf;
use std::time::Duration;

use tauri::{AppHandle, Manager};

const ROUTES: [&str; 3] = ["etat", "texte", "generer"];
const FERME: &str = "Kywe n'est pas ouvert sur ce PC. Ouvre Kywe puis réessaie.";

#[derive(serde::Deserialize)]
struct Acces {
    app: String,
    port: Option<u16>,
    jeton: Option<String>,
    #[serde(default)]
    exe: String,
}

fn lire_acces(app: &AppHandle) -> Option<Acces> {
    let fichier = app.path().config_dir().ok()?.join("Kywe").join("kywe_ia.json");
    let a: Acces = serde_json::from_str(&std::fs::read_to_string(fichier).ok()?).ok()?;
    (a.app == "Kywe").then_some(a)
}

async fn demander(port: u16, jeton: &str, route: &str, corps: String) -> Result<serde_json::Value, String> {
    // L'état répond tout de suite ; une lecture de document peut prendre plusieurs minutes.
    let delai = if route == "etat" { 5 } else { 1800 };
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(delai))
        .build()
        .map_err(|e| e.to_string())?;
    let reponse = client
        .post(format!("http://127.0.0.1:{port}/v1/{route}"))
        .header("Authorization", format!("Bearer {jeton}"))
        .header("Content-Type", "application/json")
        .body(corps)
        .send()
        .await
        .map_err(|e| if e.is_connect() { FERME.to_string() } else { format!("L'IA locale ne répond pas : {e}") })?;
    // Le port a pu être repris par un autre programme après un arrêt brutal de Kywe.
    if reponse.status().as_u16() == 401 {
        return Err(FERME.into());
    }
    let texte = reponse.text().await.map_err(|e| e.to_string())?;
    let v: serde_json::Value = serde_json::from_str(&texte).map_err(|_| "Réponse de Kywe illisible.".to_string())?;
    if v["ok"] == true {
        Ok(v["resultat"].clone())
    } else {
        Err(v["erreur"].as_str().unwrap_or("Kywe a refusé la demande.").to_string())
    }
}

#[tauri::command]
pub async fn ia_locale(app: AppHandle, route: String, corps: serde_json::Value) -> Result<serde_json::Value, String> {
    if !ROUTES.contains(&route.as_str()) {
        return Err("Demande inconnue.".into());
    }
    let acces = lire_acces(&app).ok_or("Kywe (version 2.7 ou plus récente) n'a pas encore été ouvert sur ce PC.")?;
    let (Some(port), Some(jeton)) = (acces.port, acces.jeton) else {
        return Err(FERME.into());
    };
    demander(port, &jeton, &route, corps.to_string()).await
}

// Ouvre l'app Kywe installée sur ce PC.
#[tauri::command]
pub fn ouvrir_kywe(app: AppHandle) -> Result<(), String> {
    let exe = lire_acces(&app).map(|a| PathBuf::from(a.exe)).filter(|p| p.is_absolute() && p.is_file());
    let exe = exe.or_else(|| Some(PathBuf::from("/opt/Kywe/kywe-desktop")).filter(|p| p.is_file()));
    let exe = exe.ok_or("Kywe est introuvable sur ce PC : installe-le, puis ouvre-le une première fois.")?;
    let nom = exe.file_stem().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
    if !nom.starts_with("kywe") {
        return Err("Kywe est introuvable sur ce PC.".into());
    }
    std::process::Command::new(exe).spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    fn serveur(reponse: &'static str) -> u16 {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        std::thread::spawn(move || {
            let (mut f, _) = l.accept().unwrap();
            let mut b = [0u8; 4096];
            let _ = f.read(&mut b);
            let _ = f.write_all(reponse.as_bytes());
        });
        port
    }

    fn appeler(port: u16) -> Result<serde_json::Value, String> {
        tokio::runtime::Runtime::new().unwrap().block_on(demander(port, "x", "etat", "{}".into()))
    }

    #[test]
    fn reponses() {
        // Un proxy configuré ne doit jamais voir passer la demande.
        std::env::set_var("HTTP_PROXY", "http://127.0.0.1:1");
        let ok = serveur("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n{\"ok\":true,\"resultat\":{\"pret\":true}}");
        assert_eq!(appeler(ok).unwrap()["pret"], true);
        let ko = serveur("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n{\"ok\":false,\"erreur\":\"non\"}");
        assert_eq!(appeler(ko).unwrap_err(), "non");
        let autre = serveur("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        assert_eq!(appeler(autre).unwrap_err(), FERME);
        // Une redirection vers l'extérieur n'est pas suivie.
        let redir = serveur("HTTP/1.1 307 T\r\nLocation: http://example.com/\r\nConnection: close\r\n\r\n");
        assert_eq!(appeler(redir).unwrap_err(), "Réponse de Kywe illisible.");
        assert_eq!(appeler(1).unwrap_err(), FERME);
    }
}
