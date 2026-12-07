// Lecture d'une boîte mail en IMAP, en lecture seule, pour retrouver les factures reçues par e-mail.
//
// - Connexion TLS directe (port 993 en général), certificats du système.
// - Les dossiers sont ouverts avec EXAMINE : aucun message n'est marqué lu, déplacé ni supprimé.
// - Le mot de passe est transmis à chaque appel par l'interface (stocké à part, comme la clé IA).
use std::net::TcpStream;
use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use imap_proto::NameAttribute;
use mail_parser::MessageParser;
use serde::{Deserialize, Serialize};

type Session = imap::Session<rustls::StreamOwned<rustls::ClientConnection, TcpStream>>;

#[derive(Deserialize, Clone)]
pub struct ConfigMail {
    hote: String,
    port: u16,
    utilisateur: String,
    #[serde(rename = "motDePasse")]
    mot_de_passe: String,
}

#[derive(Serialize)]
pub struct DossierMail {
    nom: String,
    libelle: String,
}

#[derive(Deserialize)]
pub struct Curseur {
    #[serde(rename = "uidValidity")]
    uid_validity: u32,
    #[serde(rename = "dernierUid")]
    dernier_uid: u32,
}

#[derive(Serialize)]
pub struct EnteteMail {
    uid: u32,
    date: String,
    de: String,
    sujet: String,
    #[serde(rename = "piecesJointes")]
    pieces_jointes: bool,
    taille: u32,
}

#[derive(Serialize)]
pub struct ListeMails {
    #[serde(rename = "uidValidity")]
    uid_validity: u32,
    messages: Vec<EnteteMail>,
}

#[derive(Serialize)]
pub struct PieceJointe {
    nom: String,
    mime: String,
    donnees: String,
}

#[derive(Serialize)]
pub struct MailComplet {
    uid: u32,
    pieces: Vec<PieceJointe>,
}

fn connecter(cfg: &ConfigMail) -> Result<Session, String> {
    let hote = cfg.hote.trim();
    if hote.is_empty() {
        return Err("Serveur IMAP manquant.".into());
    }
    let mut racines = rustls::RootCertStore::empty();
    let certs = rustls_native_certs::load_native_certs();
    for c in certs.certs {
        let _ = racines.add(c);
    }
    if racines.is_empty() {
        return Err("Aucun certificat racine trouvé sur ce poste.".into());
    }
    let config = rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .with_safe_default_protocol_versions()
        .map_err(|e| e.to_string())?
        .with_root_certificates(racines)
        .with_no_client_auth();
    let nom = rustls::pki_types::ServerName::try_from(hote.to_string()).map_err(|_| format!("Nom de serveur invalide : {hote}"))?;
    let connexion = rustls::ClientConnection::new(Arc::new(config), nom).map_err(|e| e.to_string())?;

    let tcp = TcpStream::connect((hote, cfg.port)).map_err(|e| format!("Connexion à {hote}:{} impossible : {e}", cfg.port))?;
    tcp.set_read_timeout(Some(Duration::from_secs(60))).ok();
    tcp.set_write_timeout(Some(Duration::from_secs(60))).ok();
    let tls = rustls::StreamOwned::new(connexion, tcp);

    let mut client = imap::Client::new(tls);
    client.read_greeting().map_err(|e| format!("Le serveur ne répond pas en IMAP sécurisé (TLS) : {e}"))?;
    client
        .login(cfg.utilisateur.trim(), &cfg.mot_de_passe)
        .map_err(|(e, _)| format!("Connexion refusée : {e}. Vérifie l'identifiant et le mot de passe (souvent un « mot de passe d'application »)."))
}

// Exécute un traitement IMAP bloquant hors du fil de l'interface
pub(crate) async fn en_arriere_plan<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

// Noms de dossiers IMAP : UTF-7 modifié (RFC 3501 §5.1.3), ex. « Envoy&AOk-s » → « Envoyés »
fn decoder_utf7(nom: &str) -> String {
    let mut res = String::new();
    let mut reste = nom;
    while let Some(i) = reste.find('&') {
        res.push_str(&reste[..i]);
        let apres = &reste[i + 1..];
        let Some(j) = apres.find('-') else {
            res.push_str(&reste[i..]);
            return res;
        };
        let code = &apres[..j];
        if code.is_empty() {
            res.push('&');
        } else {
            let b64 = code.replace(',', "/");
            match base64::engine::general_purpose::STANDARD_NO_PAD.decode(b64.trim_end_matches('=')) {
                Ok(octets) => {
                    let unites: Vec<u16> = octets.chunks_exact(2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect();
                    res.push_str(&String::from_utf16_lossy(&unites));
                }
                Err(_) => {
                    res.push('&');
                    res.push_str(code);
                    res.push('-');
                }
            }
        }
        reste = &apres[j + 1..];
    }
    res.push_str(reste);
    res
}

// Date IMAP : 2026-03-05 → 5-Mar-2026
fn date_imap(iso: &str) -> Option<String> {
    const MOIS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    let mut p = iso.get(..10)?.split('-');
    let (a, m, j) = (p.next()?, p.next()?.parse::<usize>().ok()?, p.next()?.parse::<u32>().ok()?);
    Some(format!("{j}-{}-{a}", MOIS.get(m.checked_sub(1)?)?))
}

// Mot de recherche sûr pour IMAP : ASCII, sans guillemets (évite CHARSET et les injections)
fn mot_imap(s: &str) -> Option<String> {
    let m: String = s.chars().filter(|c| c.is_ascii_graphic() && *c != '"' && *c != '\\').collect();
    (m.len() >= 3).then_some(m)
}

#[tauri::command]
pub async fn mail_dossiers(config: ConfigMail) -> Result<Vec<DossierMail>, String> {
    en_arriere_plan(move || {
        let mut s = connecter(&config)?;
        let noms = s.list(None, Some("*")).map_err(|e| e.to_string())?;
        let mut res: Vec<DossierMail> = noms
            .iter()
            .filter(|n| !n.attributes().iter().any(|a| matches!(a, NameAttribute::NoSelect)))
            .map(|n| DossierMail { nom: n.name().to_string(), libelle: decoder_utf7(n.name()) })
            .collect();
        res.sort_by(|a, b| (a.nom != "INBOX").cmp(&(b.nom != "INBOX")).then(a.libelle.cmp(&b.libelle)));
        let _ = s.logout();
        Ok(res)
    })
    .await
}

// Critère de recherche IMAP : dates (AAAA-MM-JJ, jusqua exclu) et mots (au moins un dans l'expéditeur, le sujet ou le texte)
fn criteres(uid_min: Option<u32>, depuis: Option<&str>, jusqua: Option<&str>, mots: &[String]) -> String {
    let mut c: Vec<String> = Vec::new();
    if let Some(u) = uid_min {
        c.push(format!("UID {u}:*"));
    }
    if let Some(d) = depuis.and_then(date_imap) {
        c.push(format!("SINCE {d}"));
    }
    if let Some(d) = jusqua.and_then(date_imap) {
        c.push(format!("BEFORE {d}"));
    }
    let mots: Vec<String> = mots.iter().filter_map(|m| mot_imap(m)).collect();
    if let Some(dernier) = mots.last() {
        // OR imbriqués : OR (a) (OR (b) (c))
        let terme = |m: &str| format!("OR OR FROM \"{m}\" SUBJECT \"{m}\" BODY \"{m}\"");
        let mut requete = terme(dernier);
        for m in mots.iter().rev().skip(1) {
            requete = format!("OR ({}) ({requete})", terme(m));
        }
        c.push(format!("({requete})"));
    }
    if c.is_empty() {
        c.push("ALL".into());
    }
    c.join(" ")
}

fn chercher(s: &mut Session, critere: &str, uid_min: u32) -> Result<Vec<EnteteMail>, String> {
    let mut uids: Vec<u32> = s.uid_search(critere).map_err(|e| e.to_string())?.into_iter().filter(|u| *u >= uid_min).collect();
    uids.sort_unstable();
    let parseur = MessageParser::new();
    let mut messages = Vec::new();
    for lot in uids.chunks(200) {
        let ens = lot.iter().map(|u| u.to_string()).collect::<Vec<_>>().join(",");
        let reponses = s.uid_fetch(&ens, "(UID RFC822.SIZE INTERNALDATE BODY.PEEK[HEADER])").map_err(|e| e.to_string())?;
        for f in reponses.iter() {
            let Some(uid) = f.uid else { continue };
            let (de, sujet, pieces_jointes) = f
                .header()
                .and_then(|h| parseur.parse_headers(h))
                .map(|m| {
                    let de = m
                        .from()
                        .and_then(|l| l.first())
                        .map(|a| match (a.name(), a.address()) {
                            (Some(n), Some(ad)) => format!("{n} <{ad}>"),
                            (None, Some(ad)) => ad.to_string(),
                            (Some(n), None) => n.to_string(),
                            _ => String::new(),
                        })
                        .unwrap_or_default();
                    let pj = m
                        .content_type()
                        .map(|c| {
                            let t = c.ctype().to_ascii_lowercase();
                            let st = c.subtype().unwrap_or("").to_ascii_lowercase();
                            (t == "multipart" && (st == "mixed" || st == "report")) || t == "application" || t == "image"
                        })
                        .unwrap_or(false);
                    (de, m.subject().unwrap_or("").to_string(), pj)
                })
                .unwrap_or_default();
            messages.push(EnteteMail {
                uid,
                date: f.internal_date().map(|d| d.format("%Y-%m-%d").to_string()).unwrap_or_default(),
                de,
                sujet,
                pieces_jointes,
                taille: f.size.unwrap_or(0),
            });
        }
    }
    Ok(messages)
}

fn ouvrir(s: &mut Session, dossier: &str) -> Result<u32, String> {
    let boite = s.examine(dossier).map_err(|e| format!("Dossier « {} » : {e}", decoder_utf7(dossier)))?;
    Ok(boite.uid_validity.unwrap_or(0))
}

/// Nouveaux messages d'un dossier depuis une date, en reprenant après le dernier message déjà vu
/// (le curseur est ignoré si le serveur a réindexé le dossier).
#[tauri::command]
pub async fn mail_entetes(config: ConfigMail, dossier: String, curseur: Option<Curseur>, depuis: Option<String>) -> Result<ListeMails, String> {
    en_arriere_plan(move || {
        let mut s = connecter(&config)?;
        let uid_validity = ouvrir(&mut s, &dossier)?;
        let uid_min = curseur.filter(|c| c.uid_validity == uid_validity && uid_validity != 0).map(|c| c.dernier_uid + 1);
        let critere = criteres(uid_min, depuis.as_deref(), None, &[]);
        let messages = chercher(&mut s, &critere, uid_min.unwrap_or(1))?;
        let _ = s.logout();
        Ok(ListeMails { uid_validity, messages })
    })
    .await
}

#[derive(Deserialize)]
pub struct Recherche {
    id: String,
    depuis: String,
    jusqua: String,
    mots: Vec<String>,
}

#[derive(Serialize)]
pub struct ResultatRecherche {
    id: String,
    messages: Vec<EnteteMail>,
}

/// Plusieurs recherches dans un même dossier, sur une seule connexion (une par mouvement bancaire à justifier).
#[tauri::command]
pub async fn mail_rechercher(config: ConfigMail, dossier: String, recherches: Vec<Recherche>) -> Result<Vec<ResultatRecherche>, String> {
    en_arriere_plan(move || {
        let mut s = connecter(&config)?;
        ouvrir(&mut s, &dossier)?;
        let mut res = Vec::new();
        for r in recherches {
            if r.mots.iter().filter_map(|m| mot_imap(m)).next().is_none() {
                continue;
            }
            let critere = criteres(None, Some(&r.depuis), Some(&r.jusqua), &r.mots);
            res.push(ResultatRecherche { id: r.id, messages: chercher(&mut s, &critere, 1)? });
        }
        let _ = s.logout();
        Ok(res)
    })
    .await
}

fn extension_pour(mime: &str) -> &'static str {
    match mime {
        "application/pdf" => "pdf",
        "image/jpeg" | "image/jpg" => "jpg",
        "image/png" => "png",
        "image/webp" => "webp",
        "image/gif" => "gif",
        _ => "",
    }
}

/// Pièces jointes PDF et images des messages demandés (y compris dans les mails transférés).
/// Les petites images (logos, signatures) sont ignorées.
#[tauri::command]
pub async fn mail_pieces_jointes(config: ConfigMail, dossier: String, uids: Vec<u32>) -> Result<Vec<MailComplet>, String> {
    en_arriere_plan(move || {
        let mut s = connecter(&config)?;
        ouvrir(&mut s, &dossier)?;
        let mut res = Vec::new();
        for lot in uids.chunks(10) {
            let ens = lot.iter().map(|u| u.to_string()).collect::<Vec<_>>().join(",");
            let reponses = s.uid_fetch(&ens, "(UID BODY.PEEK[])").map_err(|e| e.to_string())?;
            for f in reponses.iter() {
                let (Some(uid), Some(brut)) = (f.uid, f.body()) else { continue };
                res.push(MailComplet { uid, pieces: extraire_pieces(brut, uid) });
            }
        }
        let _ = s.logout();
        Ok(res)
    })
    .await
}

fn extraire_pieces(brut: &[u8], uid: u32) -> Vec<PieceJointe> {
    let b64 = base64::engine::general_purpose::STANDARD;
    let mut pieces = Vec::new();
    let Some(m) = MessageParser::new().parse(brut) else { return pieces };
    for part in m.parts() {
        if part.is_multipart() || part.is_message() || part.is_text() {
            continue;
        }
        let nom = part.attachment_name().unwrap_or("").trim().to_string();
        let mut mime = part
            .content_type()
            .map(|c| format!("{}/{}", c.ctype(), c.subtype().unwrap_or("")).to_ascii_lowercase())
            .unwrap_or_default();
        // Certains expéditeurs envoient les PDF en application/octet-stream
        if extension_pour(&mime).is_empty() && nom.to_ascii_lowercase().ends_with(".pdf") {
            mime = "application/pdf".into();
        }
        let ext = extension_pour(&mime);
        if ext.is_empty() {
            continue;
        }
        let octets = part.decoded();
        if mime.starts_with("image/") && (octets.len() < 30_000 || (part.is_inline() && nom.is_empty())) {
            continue;
        }
        let bas = nom.to_ascii_lowercase();
        let nom = if nom.is_empty() {
            format!("mail-{uid}-{}.{ext}", pieces.len() + 1)
        } else if bas.ends_with(&format!(".{ext}")) || (ext == "jpg" && bas.ends_with(".jpeg")) {
            nom
        } else {
            format!("{nom}.{ext}")
        };
        pieces.push(PieceJointe { nom, mime, donnees: b64.encode(&octets) });
    }
    pieces
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utf7() {
        assert_eq!(decoder_utf7("INBOX"), "INBOX");
        assert_eq!(decoder_utf7("Envoy&AOk-s"), "Envoyés");
        assert_eq!(decoder_utf7("A&-B"), "A&B");
        assert_eq!(decoder_utf7("&ZeVnLIqe-"), "日本語");
    }

    #[test]
    fn dates() {
        assert_eq!(date_imap("2026-03-05").as_deref(), Some("5-Mar-2026"));
        assert_eq!(date_imap("2026-12-31").as_deref(), Some("31-Dec-2026"));
        assert_eq!(date_imap("n/a"), None);
    }

    #[test]
    fn pieces_jointes() {
        let pdf = base64::engine::general_purpose::STANDARD.encode(b"%PDF-1.4 facture");
        let logo = base64::engine::general_purpose::STANDARD.encode([0u8; 500]);
        let transfere = format!(
            "Subject: Ta facture\r\nContent-Type: multipart/mixed; boundary=\"i\"\r\n\r\n--i\r\nContent-Type: application/octet-stream; name=\"Rechnung 12.PDF\"\r\nContent-Disposition: attachment; filename=\"Rechnung 12.PDF\"\r\nContent-Transfer-Encoding: base64\r\n\r\n{pdf}\r\n--i--\r\n"
        );
        let brut = format!(
            "From: =?UTF-8?Q?Soci=C3=A9t=C3=A9?= <f@ex.ch>\r\nSubject: =?UTF-8?Q?Re=C3=A7u?=\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=\"b\"\r\n\r\n--b\r\nContent-Type: multipart/related; boundary=\"r\"\r\n\r\n--r\r\nContent-Type: text/html\r\n\r\n<p>Merci</p>\r\n--r\r\nContent-Type: image/png\r\nContent-Disposition: inline\r\nContent-Transfer-Encoding: base64\r\n\r\n{logo}\r\n--r--\r\n--b\r\nContent-Type: application/pdf; name=\"facture.pdf\"\r\nContent-Disposition: attachment; filename=\"facture.pdf\"\r\nContent-Transfer-Encoding: base64\r\n\r\n{pdf}\r\n--b\r\nContent-Type: message/rfc822\r\n\r\n{transfere}\r\n--b--\r\n"
        );
        let p = extraire_pieces(brut.as_bytes(), 7);
        let noms: Vec<&str> = p.iter().map(|x| x.nom.as_str()).collect();
        assert_eq!(noms, vec!["facture.pdf", "Rechnung 12.PDF"]);
        assert!(p.iter().all(|x| x.mime == "application/pdf"));
        let m = MessageParser::new().parse_headers(brut.as_bytes()).unwrap();
        assert_eq!(m.subject(), Some("Reçu"));
        assert_eq!(m.from().and_then(|l| l.first()).and_then(|a| a.name()), Some("Société"));
    }

    #[test]
    fn requetes() {
        assert_eq!(criteres(Some(5), Some("2026-01-01"), None, &[]), "UID 5:* SINCE 1-Jan-2026");
        assert_eq!(criteres(None, None, None, &[]), "ALL");
        let m = vec!["Swisscom".to_string(), "é".to_string(), "49.90".to_string()];
        assert_eq!(
            criteres(None, Some("2026-02-01"), Some("2026-03-10"), &m),
            "SINCE 1-Feb-2026 BEFORE 10-Mar-2026 (OR (OR OR FROM \"Swisscom\" SUBJECT \"Swisscom\" BODY \"Swisscom\") (OR OR FROM \"49.90\" SUBJECT \"49.90\" BODY \"49.90\"))"
        );
    }

    #[test]
    fn mots() {
        assert_eq!(mot_imap("Mig\"ros").as_deref(), Some("Migros"));
        assert_eq!(mot_imap("é"), None);
    }
}
