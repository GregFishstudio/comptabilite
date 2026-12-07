// Envoi d'un devis, d'une facture ou d'un avoir par e-mail (SMTP), avec le PDF en pièce jointe.
// Même boîte et même mot de passe que la lecture des factures reçues (IA › Réglages › Boîte mail).
import { invoke } from '@tauri-apps/api/core'
import { state, calculs, contactDe } from '../store.js'
import { chargerMotDePasse } from './mail.js'
import { construirePdf, nomFichierPdf } from './export.js'
import { chf, dateCH, nomContact } from './format.js'

// Serveur d'envoi des fournisseurs courants, d'après leur serveur IMAP
const SMTP = {
  'mail.infomaniak.com': ['mail.infomaniak.com', 465],
  'imap.gmail.com': ['smtp.gmail.com', 465],
  'outlook.office365.com': ['smtp.office365.com', 587],
  'imaps.bluewin.ch': ['smtpauths.bluewin.ch', 465],
  'imap.mail.me.com': ['smtp.mail.me.com', 587],
  'imap.mail.hostpoint.ch': ['asmtp.mail.hostpoint.ch', 465],
}

/** Serveur d'envoi : celui des réglages, sinon déduit du serveur IMAP. */
export function serveurEnvoi() {
  const M = state.mail
  const imap = String(M.hote || '').trim().toLowerCase()
  const [hote, port] = SMTP[imap] || [imap.replace(/^imaps?\./, 'smtp.'), 465]
  return M.smtpHote?.trim() ? { hote: M.smtpHote.trim(), port: Number(M.smtpPort) || 465 } : { hote, port: Number(M.smtpPort) || port }
}

export const expediteur = () => {
  const M = state.mail
  return (M.expediteur?.trim() || (M.utilisateur?.includes('@') ? M.utilisateur : state.entreprise.email) || '').trim()
}

export const envoiConfigure = async () => !!(serveurEnvoi().hote && state.mail.utilisateur?.trim() && expediteur() && (await chargerMotDePasse()))

async function config() {
  if (!(await envoiConfigure())) throw new Error('Boîte mail non configurée : renseigne-la dans IA › Réglages.')
  return { ...serveurEnvoi(), utilisateur: state.mail.utilisateur.trim(), motDePasse: await chargerMotDePasse() }
}

export const testerEnvoi = async () => invoke('mail_tester_envoi', { config: await config() })

export const separerAdresses = (s) => String(s || '').split(/[,;\s]+/).filter(Boolean)
export const adresseValide = (a) => /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>".]+$/.test(a)

const TITRES = { devis: 'Devis', facture: 'Facture', avoir: 'Avoir' }

/** Remplace {numero}, {titre}, {montant}, {date}, {echeance}, {client}, {entreprise} dans un texte. */
export function remplirModele(texte, doc) {
  const c = calculs.value.get(doc.id) || {}
  const v = {
    numero: doc.numero || '', titre: doc.titre || '', montant: `${state.parametres.devise} ${chf(c.total)}`,
    date: dateCH(doc.date), echeance: dateCH(doc.echeance), client: nomContact(contactDe(doc)), entreprise: state.entreprise.nom,
  }
  return String(texte || '').replace(/\{(\w+)\}/g, (tout, k) => (k in v ? v[k] : tout))
}

/** Mail proposé pour un document émis : l'utilisateur le relit et le modifie avant l'envoi. */
export function preparerMail(doc) {
  const sujet = [`${TITRES[doc.type]} ${doc.numero}`, doc.titre].filter(Boolean).join(' – ')
  return {
    a: contactDe(doc)?.email || '', cc: '', copie: state.mail.envoiCopie !== false,
    sujet: state.entreprise.nom ? `${sujet} – ${state.entreprise.nom}` : sujet,
    texte: remplirModele(state.parametres.documents.textes[doc.type + 'Mail'], doc),
  }
}

/** Envoie le document et note l'envoi dans doc.envois. */
export async function envoyerDocument(doc, mail) {
  if (!doc.numero || doc.statut === 'brouillon' || doc.statut === 'annule') throw new Error('Seul un document émis peut être envoyé.')
  const a = separerAdresses(mail.a), cc = separerAdresses(mail.cc)
  if (!a.length) throw new Error('Indique l\'adresse e-mail du client.')
  const fausse = [...a, ...cc].find((x) => !adresseValide(x))
  if (fausse) throw new Error(`Adresse e-mail invalide : ${fausse}`)
  if (!mail.sujet.trim()) throw new Error('Indique un objet.')
  const cfg = await config()
  const pdf = await construirePdf(doc)
  const piece = pdf.output('datauristring').split('base64,')[1]
  await invoke('mail_envoyer', {
    config: cfg,
    message: { deNom: state.entreprise.nom || '', de: expediteur(), a, cc, copie: !!mail.copie, sujet: mail.sujet.trim(), texte: mail.texte, pieceNom: nomFichierPdf(doc), piece },
  })
  state.mail.envoiCopie = !!mail.copie
  doc.envois = [...(doc.envois || []), { date: new Date().toISOString(), a: [...a, ...cc].join(', '), sujet: mail.sujet.trim() }]
  const contact = contactDe(doc)
  if (contact && !contact.email) contact.email = a[0]
}
