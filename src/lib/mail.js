// Boîte mail (IMAP, lecture seule) : factures reçues par e-mail et recherche des justificatifs manquants.
// Rien n'est modifié sur le serveur : les dossiers sont ouverts en lecture seule, aucun mail n'est marqué lu.
// Le mot de passe est stocké dans un fichier à part (jamais dans compta_data.json ni dans les sauvegardes).
import { invoke } from '@tauri-apps/api/core'
import { readTextFile, writeTextFile, remove, BaseDirectory } from '@tauri-apps/plugin-fs'
import { state, calculs, achatsIdx, rapprocher } from '../store.js'
import { ajouterPieceOctets, statutPiece, traiterPiece, cheminAbsolu, manqueJustificatif, debitsSansJustificatif } from './controle.js'
import { addDays, today } from './format.js'

const FICHIER_MDP = 'mail_mdp.txt'
const base = { baseDir: BaseDirectory.AppLocalData }

let mdpCache = null
export async function chargerMotDePasse() {
  if (mdpCache !== null) return mdpCache
  try { mdpCache = await readTextFile(FICHIER_MDP, base) } catch { mdpCache = '' }
  return mdpCache
}
export async function enregistrerMotDePasse(mdp) {
  mdpCache = mdp
  if (mdp) await writeTextFile(FICHIER_MDP, mdp, base)
  else { try { await remove(FICHIER_MDP, base) } catch { /* absent */ } }
}

export const mailConfigure = () => !!(state.mail.hote?.trim() && state.mail.utilisateur?.trim() && state.mail.dossiers?.length)
export const libelleDossier = (nom) => state.mail.libelles?.[nom] || (nom === 'INBOX' ? 'Boîte de réception' : nom)

async function config() {
  const M = state.mail
  const motDePasse = await chargerMotDePasse()
  if (!M.hote?.trim() || !M.utilisateur?.trim() || !motDePasse) throw new Error('Boîte mail non configurée : renseigne-la dans IA › Réglages.')
  return { hote: M.hote.trim(), port: Number(M.port) || 993, utilisateur: M.utilisateur.trim(), motDePasse }
}

/** Teste la connexion et renvoie les dossiers de la boîte. */
export async function listerDossiers() {
  const dossiers = await invoke('mail_dossiers', { config: await config() })
  state.mail.libelles = Object.fromEntries(dossiers.map((d) => [d.nom, d.libelle]))
  return dossiers
}

// Un mail avec pièce jointe et l'un de ces mots dans le sujet ou l'expéditeur est probablement une facture
const MOTS_FACTURE = /factur|invoice|rechnung|quittanc|re[çc]u\b|receipt|beleg|\bbill|commande|order|paiement|payment|zahlung|abonnement|\babo\b|d[ée]compte|relev[ée]|statement|auszug|fattura|ricevuta|avis de d[ée]bit|prime|cotisation|mahnung|rappel|billing|compta|buchhaltung/i
export const ressembleFacture = (m) => MOTS_FACTURE.test(`${m.sujet} ${m.de}`)

const octetsDe = (b64) => {
  const s = atob(b64)
  const o = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) o[i] = s.charCodeAt(i)
  return o
}

// Télécharge les pièces jointes des mails donnés et les ajoute aux documents (un contenu déjà connu n'est pas dupliqué)
async function importerPiecesJointes(cfg, dossier, messages, progression) {
  const res = { pieces: 0, ajoutees: [] }
  for (let i = 0; i < messages.length; i += 10) {
    const lot = messages.slice(i, i + 10)
    progression(`${libelleDossier(dossier)} : pièces jointes ${Math.min(i + 10, messages.length)} / ${messages.length}`)
    const mails = await invoke('mail_pieces_jointes', { config: cfg, dossier, uids: lot.map((m) => m.uid) })
    for (const m of mails) {
      const info = lot.find((x) => x.uid === m.uid) || {}
      for (const pj of m.pieces) {
        const avant = state.pieces.length
        const p = await ajouterPieceOctets(pj.nom, octetsDe(pj.donnees), { source: `Mail · ${info.de} · ${info.sujet}` })
        res.pieces++
        if (state.pieces.length > avant) {
          p.mail = { dossier, uid: m.uid, date: info.date, de: info.de, sujet: info.sujet }
          res.ajoutees.push(p)
        }
      }
    }
  }
  return res
}

/** Nouveaux mails depuis le dernier passage : pièces jointes des factures probables ajoutées aux documents. */
export async function recupererFactures(progression = () => {}) {
  const cfg = await config()
  const M = state.mail
  const depuis = M.depuis || state.parametres.exercice.debut
  const res = { mails: 0, retenus: 0, pieces: 0, nouvelles: 0 }
  for (const dossier of M.dossiers) {
    progression(`${libelleDossier(dossier)} : recherche des nouveaux mails…`)
    const c = M.curseurs[dossier]
    const liste = await invoke('mail_entetes', { config: cfg, dossier, curseur: c || null, depuis })
    const retenus = liste.messages.filter((m) => m.piecesJointes && m.taille < 40e6 && (M.toutesPiecesJointes || ressembleFacture(m)))
    const r = await importerPiecesJointes(cfg, dossier, retenus, progression)
    res.mails += liste.messages.length
    res.retenus += retenus.length
    res.pieces += r.pieces
    res.nouvelles += r.ajoutees.length
    // Curseur avancé seulement une fois le dossier entièrement traité
    let dernier = c?.uidValidity === liste.uidValidity ? c.dernierUid : 0
    for (const m of liste.messages) if (m.uid > dernier) dernier = m.uid
    M.curseurs[dossier] = { uidValidity: liste.uidValidity, dernierUid: dernier }
  }
  M.dernierReleve = new Date().toISOString()
  return res
}

/** Repart de zéro au prochain passage (après un changement de date de départ ou de dossiers). */
export function reinitialiserMail() {
  state.mail.curseurs = {}
  state.mail.recherches = {}
}

// ── Justificatifs manquants ─────────────────────────
// Mots qui ne désignent pas le fournisseur dans un libellé bancaire
const MOTS_VIDES = new Set(('ACHAT ACHATS PAIEMENT PAYMENT ZAHLUNG CARTE KARTE CARD DEBIT DEBITKARTE DEBITCARD TWINT VIREMENT UEBERWEISUNG ORDRE '
  + 'EBANKING BANKING ONLINE SHOP STORE MAESTRO VISA MASTERCARD LASTSCHRIFT DIRECT BANCAIRE BANQUE POST POSTFINANCE COMPTE '
  + 'SUISSE SCHWEIZ SWITZERLAND SVIZZERA ZURICH GENEVE LAUSANNE BERNE BERN BASEL BALE NEUCHATEL FRIBOURG SION LUZERN LUGANO '
  + 'SARL GMBH SOCIETE WWW HTTP HTTPS NOTRE VOTRE FACTURE REFERENCE MONTANT DATE TRANSACTION CREDIT SUISSE GUTSCHRIFT '
  + 'AUFTRAG DAUERAUFTRAG PERMANENT MOBILE APPLE GOOGLE PAYPAL SUMUP').split(' '))

export function motsRecherche(t) {
  const texte = [t.contrepartie, t.libelle].filter(Boolean).join(' ')
  const mots = texte.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().split(/[^A-Z0-9]+/)
    .filter((m) => m.length >= 4 && !/\d/.test(m) && !MOTS_VIDES.has(m))
  const res = [...new Set(mots)].slice(0, 2)
  // Le montant figure souvent dans le texte du mail (« Total CHF 49.90 »)
  const montant = Math.abs(t.montant)
  if (montant >= 10) res.push(montant.toFixed(2), montant.toFixed(2).replace('.', ','))
  return res
}

const ecartJours = (a, b) => Math.abs(new Date(a) - new Date(b)) / 864e5

/**
 * Cherche dans les mails, pour chaque débit sans justificatif, les messages proches (même fournisseur ou même montant,
 * de 45 jours avant à 7 jours après le débit). Les pièces jointes trouvées sont ajoutées aux documents.
 */
export async function chercherDansMails(progression = () => {}) {
  const cfg = await config()
  const M = state.mail
  const tous = debitsSansJustificatif(state.parametres.exercice.debut, today())
  // Oublie les recherches des mouvements justifiés depuis
  const ids = new Set(tous.map((x) => x.t.id))
  for (const id of Object.keys(M.recherches)) if (!ids.has(id)) delete M.recherches[id]
  // Un mouvement déjà cherché n'est recherché à nouveau que si la facture pouvait encore arriver
  const manquants = tous.filter(({ t }) => !M.recherches[t.id] || M.recherches[t.id].le < addDays(t.date, 7)).slice(0, 200)
  const res = { cherches: manquants.length, mails: 0, nouvelles: [] }
  if (!manquants.length) return res

  const recherches = manquants.map(({ t }) => ({ id: t.id, depuis: addDays(t.date, -45), jusqua: addDays(t.date, 8), mots: motsRecherche(t) }))
  const trouves = new Map()
  for (const dossier of M.dossiers) {
    for (let i = 0; i < recherches.length; i += 25) {
      progression(`${libelleDossier(dossier)} : recherche ${Math.min(i + 25, recherches.length)} / ${recherches.length} mouvements`)
      for (const r of await invoke('mail_rechercher', { config: cfg, dossier, recherches: recherches.slice(i, i + 25) })) {
        trouves.set(r.id, [...(trouves.get(r.id) || []), ...r.messages.map((m) => ({ ...m, dossier }))])
      }
    }
  }

  // Pour chaque mouvement : les 3 mails avec pièce jointe les plus proches de la date du débit
  const aTelecharger = new Map()
  for (const { t } of manquants) {
    const l = (trouves.get(t.id) || []).sort((a, b) => ecartJours(a.date, t.date) - ecartJours(b.date, t.date))
    res.mails += l.length
    M.recherches[t.id] = { le: today(), total: l.length, mails: l.slice(0, 3).map(({ date, de, sujet, piecesJointes }) => ({ date, de, sujet, piecesJointes })) }
    for (const m of l.filter((x) => x.piecesJointes && x.taille < 40e6).slice(0, 3)) {
      if (!aTelecharger.has(m.dossier)) aTelecharger.set(m.dossier, new Map())
      aTelecharger.get(m.dossier).set(m.uid, m)
    }
  }
  for (const [dossier, m] of aTelecharger) res.nouvelles.push(...(await importerPiecesJointes(cfg, dossier, [...m.values()], progression)).ajoutees)
  return res
}

// Pièce lue par l'IA, pas encore utilisée : facture à comptabiliser ou quittance non reliée
const pieceLibre = (p) => {
  const x = p.extraction, s = statutPiece(p)
  if (!x || p.lienTransactionId) return false
  if (s === 'analyse') return ['comptabiliser_achat', 'justificatif_paiement'].includes(x.action)
  return s === 'classe' && x.action === 'justificatif_paiement' && !p.lienAchatId
}

// Même montant au centime, en CHF, payé autrement qu'en espèces, daté de 60 jours avant à 5 jours après le débit
export function pieceCorrespond(p, t) {
  const x = p.extraction
  if (!x?.date || x.moyenPaiement === 'especes' || (x.devise || 'CHF') !== 'CHF') return false
  if (Math.abs((x.montantTTC || 0) - Math.abs(t.montant)) >= 0.01) return false
  return x.date >= addDays(t.date, -60) && x.date <= addDays(t.date, 5)
}

async function lier(t, p) {
  const manque = manqueJustificatif(t)
  if (manque === 'non rapproché') {
    // Facture pas encore comptabilisée : on la comptabilise, puis on la relie au débit
    if (p.extraction.action !== 'comptabiliser_achat') return false
    const { achat } = await traiterPiece(p)
    if (Math.abs((calculs.value.get(achat.id)?.total || 0) - Math.abs(t.montant)) < 0.01) rapprocher(t, [{ type: 'achat', id: achat.id, montant: t.montant }])
    return true
  }
  if (manque === 'facture sans pièce') {
    const a = t.allocations.map((x) => x.type === 'achat' && achatsIdx.value.get(x.id)).find((x) => x && !x.piece && !x.justificatifs?.length)
    if (!a) return false
    a.piece = await cheminAbsolu(p)
    a.pieceId = p.id
    p.achatId = a.id
    p.statut = 'comptabilise'
    return true
  }
  if (manque === 'sans pièce') {
    t.justificatifId = p.id
    t.justificatif = await cheminAbsolu(p)
    p.lienTransactionId = t.id
    p.statut = 'classe'
    return true
  }
  return false
}

/**
 * Relie aux débits sans justificatif les pièces qui leur correspondent sans ambiguïté :
 * une seule pièce pour le débit, un seul débit pour la pièce, lecture de confiance haute.
 * Renvoie le nombre de débits justifiés.
 */
export async function lierJustificatifs() {
  const manquants = debitsSansJustificatif('0000-01-01', '9999-12-31').map((x) => x.t)
  const libres = state.pieces.filter(pieceLibre)
  const parDebit = new Map(manquants.map((t) => [t.id, libres.filter((p) => pieceCorrespond(p, t))]))
  const nbDebits = new Map()
  for (const l of parDebit.values()) for (const p of l) nbDebits.set(p.id, (nbDebits.get(p.id) || 0) + 1)
  let n = 0
  for (const t of manquants) {
    const l = parDebit.get(t.id)
    if (l.length !== 1 || nbDebits.get(l[0].id) !== 1 || l[0].extraction.confiance !== 'haute') continue
    try { if (await lier(t, l[0])) n++ } catch (e) { l[0].erreur = e.message }
  }
  return n
}

/** Pièces candidates pour un débit (affichage, sans liaison automatique). */
export const piecesPossibles = (t) => state.pieces.filter((p) => pieceLibre(p) && pieceCorrespond(p, t))

/** Liaison manuelle, depuis la liste des justificatifs manquants. */
export const lierManuellement = (t, p) => lier(t, p)
