// Envoi d'un devis ou d'une facture par e-mail (SMTP), depuis la boîte de l'utilisateur.
//
// - Connexion chiffrée obligatoire : TLS direct (port 465) ou STARTTLS exigé (autres ports, 587 en général).
// - Rien ne part sans une action de l'utilisateur dans l'interface ; Kywe n'a pas accès à cette commande.
use std::time::Duration;

use base64::Engine;
use lettre::message::{header::ContentType, Attachment, Mailbox, MultiPart, SinglePart};
use lettre::transport::smtp::authentication::Credentials;
use lettre::{Address, Message, SmtpTransport, Transport};
use serde::Deserialize;

#[derive(Deserialize)]
pub struct ConfigSmtp {
    hote: String,
    port: u16,
    utilisateur: String,
    #[serde(rename = "motDePasse")]
    mot_de_passe: String,
}

#[derive(Deserialize)]
pub struct MailSortant {
    #[serde(rename = "deNom")]
    de_nom: String,
    de: String,
    a: Vec<String>,
    cc: Vec<String>,
    // Copie cachée à l'expéditeur
    copie: bool,
    sujet: String,
    texte: String,
    #[serde(rename = "pieceNom")]
    piece_nom: String,
    // PDF en base64
    piece: String,
}

fn transport(c: &ConfigSmtp) -> Result<SmtpTransport, String> {
    let hote = c.hote.trim();
    if hote.is_empty() {
        return Err("Serveur d'envoi (SMTP) manquant.".into());
    }
    let t = if c.port == 465 { SmtpTransport::relay(hote) } else { SmtpTransport::starttls_relay(hote) };
    Ok(t.map_err(|e| format!("Serveur d'envoi invalide : {e}"))?
        .port(c.port)
        .credentials(Credentials::new(c.utilisateur.trim().to_string(), c.mot_de_passe.clone()))
        .timeout(Some(Duration::from_secs(60)))
        .build())
}

fn adresse(s: &str) -> Result<Address, String> {
    s.trim().parse().map_err(|_| format!("Adresse e-mail invalide : {}", s.trim()))
}

fn construire(m: &MailSortant) -> Result<Message, String> {
    if m.a.is_empty() {
        return Err("Aucun destinataire.".into());
    }
    let de = adresse(&m.de)?;
    let mut alea = [0u8; 16];
    getrandom::getrandom(&mut alea).map_err(|e| e.to_string())?;
    let id: String = alea.iter().map(|o| format!("{o:02x}")).collect();
    let nom = m.de_nom.trim();
    let mut b = Message::builder()
        .message_id(Some(format!("<{id}@{}>", de.domain())))
        .from(Mailbox::new((!nom.is_empty()).then(|| nom.to_string()), de.clone()))
        .subject(m.sujet.replace(['\r', '\n'], " "));
    for a in &m.a {
        b = b.to(Mailbox::new(None, adresse(a)?));
    }
    for a in &m.cc {
        b = b.cc(Mailbox::new(None, adresse(a)?));
    }
    if m.copie {
        b = b.bcc(Mailbox::new(None, de));
    }
    let pdf = base64::engine::general_purpose::STANDARD.decode(&m.piece).map_err(|e| format!("PDF illisible : {e}"))?;
    let type_pdf = ContentType::parse("application/pdf").map_err(|e| e.to_string())?;
    b.multipart(
        MultiPart::mixed()
            .singlepart(SinglePart::plain(m.texte.clone()))
            .singlepart(Attachment::new(m.piece_nom.clone()).body(pdf, type_pdf)),
    )
    .map_err(|e| e.to_string())
}

fn erreur(e: lettre::transport::smtp::Error) -> String {
    let code = e.status().map(|c| c.to_string()).unwrap_or_default();
    if code.starts_with("53") {
        return format!("Connexion refusée par le serveur d'envoi : {e}. Vérifie l'identifiant et le mot de passe (souvent un « mot de passe d'application »).");
    }
    if e.is_timeout() {
        return "Le serveur d'envoi n'a pas répondu à temps. Vérifie dans ta boîte si le mail est parti avant de réessayer.".into();
    }
    format!("Envoi impossible : {e}")
}

#[tauri::command]
pub async fn mail_tester_envoi(config: ConfigSmtp) -> Result<(), String> {
    crate::mail::en_arriere_plan(move || match transport(&config)?.test_connection() {
        Ok(true) => Ok(()),
        Ok(false) => Err("Le serveur d'envoi ne répond pas correctement.".into()),
        Err(e) => Err(erreur(e)),
    })
    .await
}

#[tauri::command]
pub async fn mail_envoyer(config: ConfigSmtp, message: MailSortant) -> Result<(), String> {
    crate::mail::en_arriere_plan(move || {
        let m = construire(&message)?;
        transport(&config)?.send(&m).map(|_| ()).map_err(erreur)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use mail_parser::MessageParser;

    fn exemple() -> MailSortant {
        MailSortant {
            de_nom: "Atelier Élan, Sàrl".into(),
            de: "moi@exemple.ch".into(),
            a: vec!["client@exemple.ch".into()],
            cc: vec![],
            copie: true,
            sujet: "Facture n° 12\r\nBcc: pirate@exemple.ch".into(),
            texte: "Bonjour,\n\nMerci à vous.".into(),
            piece_nom: "RE-12_Café.pdf".into(),
            piece: base64::engine::general_purpose::STANDARD.encode(b"%PDF-1.4 test"),
        }
    }

    #[test]
    fn message_complet() {
        let m = construire(&exemple()).unwrap();
        // L'enveloppe contient le client et la copie ; l'en-tête Bcc n'est jamais transmis.
        assert_eq!(m.envelope().to().len(), 2);
        let brut = m.formatted();
        let lu = MessageParser::default().parse(&brut).unwrap();
        assert!(lu.bcc().is_none());
        assert_eq!(lu.subject().unwrap(), "Facture n° 12  Bcc: pirate@exemple.ch");
        assert_eq!(lu.from().unwrap().first().unwrap().name(), Some("Atelier Élan, Sàrl"));
        assert!(lu.body_text(0).unwrap().contains("Merci à vous."));
        let pj = lu.attachments().next().unwrap();
        assert_eq!(pj.attachment_name(), Some("RE-12_Café.pdf"));
        assert_eq!(&pj.decoded()[..], b"%PDF-1.4 test");
    }

    #[test]
    fn adresse_refusee() {
        let mut m = exemple();
        m.a = vec!["pas une adresse".into()];
        assert!(construire(&m).is_err());
    }

    // Réseau : vérifie que TLS et l'authentification sont bien exigés (identifiants volontairement faux).
    #[test]
    #[ignore]
    fn serveur_refuse_faux_identifiants() {
        for (hote, port) in [("mail.infomaniak.com", 465), ("smtp.gmail.com", 587)] {
            let c = ConfigSmtp { hote: hote.into(), port, utilisateur: "test@example.com".into(), mot_de_passe: "faux".into() };
            let e = erreur(transport(&c).unwrap().test_connection().unwrap_err());
            println!("{hote}:{port} -> {e}");
            assert!(e.starts_with("Connexion refusée"));
        }
    }
}
