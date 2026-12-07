// Pièces justificatives (tickets, factures reçues), contrôles de cohérence et bouclement.
import { writeFile, readFile, mkdir, BaseDirectory } from '@tauri-apps/plugin-fs'
import { appLocalDataDir } from '@tauri-apps/api/path'
import { state, calculs, contactDe, creerContact, creerAchat, enregistrerAchat, comptesIdx, achatsIdx, importerTransactions } from '../store.js'
import { normaliserIban } from './qrbill.js'
import { journal, mouvements, compteResultat, bilan, soldeCompte, periodesTva, decompteTva } from './compta.js'
import { calculsFiches } from './personnel.js'
import { demanderJSON, blocPiece, TYPES_PIECES, modeConfidentiel, texteLocal, montantsDuTexte, montantPresent } from './ia.js'
import { memoireIA } from './memoire.js'
import { uid, r2, today, addDays, chf, dateCH, nomContact } from './format.js'

const base = { baseDir: BaseDirectory.AppLocalData }

// ── Stockage des pièces ─────────────────────────────
async function empreinte(octets) {
  const h = await crypto.subtle.digest('SHA-256', octets)
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Copie un document dans le dossier de l'application. Un contenu déjà connu n'est pas ajouté deux fois. */
export async function ajouterPieceOctets(nom, octets, { source = '', hash = '' } = {}) {
  const ext = (nom.split('.').pop() || '').toLowerCase()
  const mime = TYPES_PIECES[ext]
  if (!mime) throw new Error(`${nom} : format non pris en charge (PDF, JPG, PNG, WEBP).`)
  hash = hash || await empreinte(octets)
  const existante = state.pieces.find((p) => p.hash === hash)
  if (existante) return existante
  const id = uid()
  const chemin = `pieces/${id}.${ext}`
  await mkdir('pieces', { ...base, recursive: true })
  await writeFile(chemin, octets, base)
  const p = { id, nom, chemin, mime, taille: octets.length, hash, source, ajouteLe: new Date().toISOString(), statut: 'a_traiter', extraction: null, achatId: null, erreur: '' }
  state.pieces.unshift(p)
  return p
}

export async function ajouterPiece(fichier) {
  return ajouterPieceOctets(fichier.name, new Uint8Array(await fichier.arrayBuffer()))
}

export const lirePiece = (p) => readFile(p.chemin, base)
export const cheminAbsolu = async (p) => `${(await appLocalDataDir()).replace(/[\\/]$/, '')}/${p.chemin}`

// Statut affiché, recalculé depuis ce qui existe vraiment (un achat supprimé rend la pièce à nouveau « à comptabiliser »)
export const statutPiece = (p) => {
  if (p.achatId && state.achats.some((a) => a.id === p.achatId)) return 'comptabilise'
  if (p.releveImportId && state.transactions.some((t) => t.importId === p.releveImportId)) return 'releve'
  if (p.statut === 'ignore') return 'ignore'
  if (p.statut === 'classe') return 'classe'
  if (p.statut === 'doublon') return 'doublon'
  return p.extraction ? 'analyse' : 'a_traiter'
}

export const TYPES_DOCUMENT = {
  ticket: 'Ticket de caisse', facture_fournisseur: 'Facture fournisseur', note_de_frais: 'Note de frais',
  quittance: 'Quittance / preuve de paiement', releve_bancaire: 'Relevé bancaire / carte', facture_client: 'Facture client',
  salaire: 'Salaire', assurance_sociale: 'Assurances sociales', impots: 'Impôts', contrat: 'Contrat', autre: 'Autre',
}
// Ce que Fish fait du document
export const ACTIONS = {
  comptabiliser_achat: 'Comptabiliser comme achat', importer_releve: 'Importer les mouvements bancaires',
  justificatif_paiement: 'Joindre à une facture existante', classer: 'Classer (sans écriture)',
}

// ── Lecture IA d'une pièce ──────────────────────────
const NULL_STR = { anyOf: [{ type: 'string' }, { type: 'null' }] }
const NULL_NUM = { anyOf: [{ type: 'number' }, { type: 'null' }] }
const SCHEMA_PIECE = {
  type: 'object',
  additionalProperties: false,
  required: ['typeDocument', 'action', 'fournisseur', 'date', 'numero', 'devise', 'montantTTC', 'tva', 'moyenPaiement', 'compte', 'categorie', 'description', 'echeance', 'reference', 'iban', 'releve', 'confiance', 'remarques'],
  properties: {
    typeDocument: { type: 'string', enum: Object.keys(TYPES_DOCUMENT) },
    action: { type: 'string', enum: Object.keys(ACTIONS) },
    fournisseur: { type: 'string', description: 'Émetteur du document (fournisseur, banque, administration…)' },
    date: { ...NULL_STR, description: 'Date du document, format AAAA-MM-JJ' },
    numero: NULL_STR,
    devise: { type: 'string', description: 'Code ISO, ex. CHF, EUR' },
    montantTTC: { type: 'number', description: 'Total payé ou à payer, TVA incluse ; 0 si sans objet' },
    tva: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['taux', 'base', 'montant'],
        properties: { taux: { type: 'number' }, base: { type: 'number', description: 'Montant TTC soumis à ce taux' }, montant: { type: 'number' } },
      },
    },
    moyenPaiement: { type: 'string', enum: ['especes', 'carte', 'twint', 'virement', 'a_payer', 'inconnu'] },
    compte: { type: 'string', description: 'Numéro de compte choisi dans la liste fournie' },
    categorie: { type: 'string', description: 'Catégorie courte en français, ex. Repas, Carburant, Loyer, Assurances' },
    description: { type: 'string', description: 'Libellé court pour la comptabilité' },
    echeance: NULL_STR,
    reference: { ...NULL_STR, description: 'Référence de paiement QR ou RF si présente' },
    iban: { ...NULL_STR, description: 'IBAN du bénéficiaire (facture) ou du compte (relevé)' },
    releve: {
      anyOf: [{ type: 'null' }, {
        type: 'object', additionalProperties: false,
        required: ['iban', 'dateDebut', 'dateFin', 'soldeInitial', 'soldeFinal', 'mouvements'],
        properties: {
          iban: NULL_STR, dateDebut: NULL_STR, dateFin: NULL_STR, soldeInitial: NULL_NUM, soldeFinal: NULL_NUM,
          mouvements: {
            type: 'array',
            items: {
              type: 'object', additionalProperties: false, required: ['date', 'libelle', 'montant'],
              properties: { date: { type: 'string' }, libelle: { type: 'string' }, montant: { type: 'number', description: 'Positif = crédit (entrée), négatif = débit (sortie)' } },
            },
          },
        },
      }],
    },
    confiance: { type: 'string', enum: ['haute', 'moyenne', 'basse'] },
    remarques: { type: 'string', description: 'Points à vérifier, vide sinon' },
  },
}

function consignesPieces() {
  const comptes = state.comptes.filter((c) => c.actif !== false && (c.type === 'charge' || /^1[2-5]/.test(c.numero) || ['2270', '2279', '8900'].includes(c.numero)))
    .map((c) => `${c.numero} ${c.nom}`).join('\n')
  return `Tu es l'assistant d'un expert-comptable suisse. Tu reçois en vrac les documents d'une petite entreprise (tickets, factures, quittances, relevés, courriers) et tu les lis un par un.
Lis le document tel quel, sans inventer : une information absente ou illisible vaut null (ou une chaîne vide), et tu le signales dans « remarques ».

typeDocument et action :
- ticket, facture_fournisseur, note_de_frais : une dépense de l'entreprise → action « comptabiliser_achat ». Une facture d'assurance, d'impôt ou de cotisations à payer est aussi une facture → « comptabiliser_achat ».
- quittance : preuve qu'une facture déjà reçue a été payée (récépissé postal, confirmation de paiement) → « justificatif_paiement ».
- releve_bancaire : relevé de compte bancaire, postal ou de carte de crédit → « importer_releve », et remplis « releve » avec chaque mouvement (montant positif = entrée, négatif = sortie). Sinon « releve » vaut null.
- facture_client (facture émise par l'entreprise elle-même), salaire, contrat, courrier, décision, attestation → « classer ».

Pour une dépense :
- montantTTC : le total effectivement payé ou à payer.
- tva : une ligne par taux de TVA suisse figurant sur la pièce (8.1, 2.6, 3.8 ; avant 2024 : 7.7, 2.5, 3.7). « base » = montant TTC soumis à ce taux. Liste vide sans TVA.
- moyenPaiement : « especes » si payé comptant, « carte » ou « twint » si indiqué, « a_payer » pour une facture avec bulletin ou délai.
- compte : le compte le plus adapté dans ce plan comptable (numéro seul) ; un bien durable de plus de 1'000 CHF va dans un compte d'immobilisation (15xx) :
${comptes}
- confiance « haute » seulement si montant, date et émetteur sont clairement lisibles.`
}

// « base » doit être TTC. Si le montant de TVA prouve qu'elle a été lue hors TVA, on la corrige.
export function corrigerBasesTva(tva) {
  return (tva || []).map((t) => {
    const ht = Math.abs(t.base * t.taux / 100 - t.montant), ttc = Math.abs(t.base * t.taux / (100 + t.taux) - t.montant)
    return t.montant > 0 && ht <= 0.03 && ht < ttc ? { ...t, base: r2(t.base + t.montant) } : t
  })
}

/** Compte utilisé la dernière fois pour ce fournisseur (nom identique), ou ''. */
export function compteHabituel(fournisseur) {
  const n = normNom(fournisseur)
  const ids = new Set(state.contacts.filter((c) => n && normNom(nomContact(c)) === n).map((c) => c.id))
  const a = state.achats.filter((x) => x.statut === 'enregistre' && ids.has(x.contactId) && x.lignes.length).sort((x, y) => (x.date < y.date ? 1 : -1))[0]
  return comptesIdx.value.has(a?.lignes[0].compte) ? a.lignes[0].compte : ''
}

// IA locale : un montant absent du texte du document a été inventé ou mal lu → à vérifier, jamais traité seul.
export function verifierMontants(x, texte) {
  const m = montantsDuTexte(texte)
  const faux = [x.montantTTC, ...(x.tva || []).map((t) => t.montant), ...(x.releve?.mouvements || []).map((t) => t.montant), x.releve?.soldeFinal].filter((n) => !montantPresent(m, n))
  if (!faux.length) return
  x.confiance = 'basse'
  x.remarques = [x.remarques, `montant introuvable dans le document : ${faux.slice(0, 5).map(chf).join(', ')}`].filter(Boolean).join(' ; ')
}

export async function analyserPiece(p) {
  p.erreur = ''
  try {
    const bloc = blocPiece(await lirePiece(p), p.mime)
    if (modeConfidentiel()) bloc.texte = await texteLocal(bloc)
    const resultat = await demanderJSON({
      systeme: consignesPieces(),
      contenu: [bloc, { type: 'text', text: `Fichier : ${p.nom}. Lis ce document.` }],
      schema: SCHEMA_PIECE,
      effort: 'low',
      maxTokens: 16000,
      tache: 'lecture',
    })
    if (!comptesIdx.value.has(resultat.compte)) resultat.compte = state.parametres.comptes.achats
    if (bloc.texte) {
      verifierMontants(resultat, bloc.texte)
      // L'IA locale choisit mal les comptes : fournisseur connu → son compte habituel, sinon relecture demandée
      const habituel = resultat.action === 'comptabiliser_achat' && compteHabituel(resultat.fournisseur)
      if (habituel) resultat.compte = habituel
      else resultat.aRelire = true
    }
    resultat.tva = corrigerBasesTva(resultat.tva)
    p.extraction = resultat
    p.statut = 'analyse'
    p.analyseLe = new Date().toISOString()
  } catch (e) {
    p.erreur = e.message
    throw e
  }
}

// Doublons probables : même montant à ±3 jours
export function doublonsPiece(p) {
  const x = p.extraction
  if (!x?.montantTTC || x.action !== 'comptabiliser_achat') return []
  const proches = (d) => d && x.date && Math.abs(new Date(d) - new Date(x.date)) <= 3 * 864e5
  const autres = state.pieces.filter((q) => q.id !== p.id && statutPiece(q) !== 'doublon' && q.extraction?.action === 'comptabiliser_achat' && Math.abs(q.extraction.montantTTC - x.montantTTC) < 0.01 && proches(q.extraction.date))
    .map((q) => `pièce « ${q.nom} »`)
  const achats = state.achats.filter((a) => a.id !== p.achatId && proches(a.date) && Math.abs((calculs.value.get(a.id)?.total || 0) - x.montantTTC) < 0.01)
    .map((a) => `achat ${a.numero || ''} ${nomContact(contactDe(a))}`.trim())
  return [...autres, ...achats]
}

const codeAchatPourTaux = (taux) => state.codesTva.find((c) => c.actif !== false && c.type === 'achat' && Math.abs(c.taux - taux) < 0.01)?.id || ''
const normNom = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9àâäéèêëïîôöùûüç]+/g, ' ').trim()
const contactPour = (nom, iban) => {
  const n = normNom(nom)
  return state.contacts.find((c) => normNom(nomContact(c)) === n)
    || state.contacts.find((c) => n.length > 3 && normNom(nomContact(c)).length > 3 && (normNom(nomContact(c)).startsWith(n) || n.startsWith(normNom(nomContact(c)))))
    || creerContact({ type: 'fournisseur', societe: nom, iban: iban || '' })
}

/** Transforme une pièce analysée en facture fournisseur enregistrée (+ paiement si comptant). */
export async function comptabiliserPiece(p) {
  const x = p.extraction
  if (!x) throw new Error('Pièce non analysée.')
  const nom = x.fournisseur?.trim() || 'Fournisseur divers'
  const contact = contactPour(nom, x.iban)
  if (contact.type === 'client') contact.type = 'les deux'
  const date = x.date || today()
  const assujetti = state.parametres.tva.assujetti
  const total = r2(x.montantTTC)

  // Une ligne par taux de TVA ; le reste (pourboire, montants hors TVA) sur une ligne sans TVA
  const lignes = []
  let reparti = 0
  if (assujetti) {
    for (const t of x.tva || []) {
      const montant = r2(t.base || 0)
      if (montant <= 0) continue
      lignes.push({ id: uid(), libelle: `${x.description || nom} (${t.taux} %)`, montant, compte: x.compte, codeTva: codeAchatPourTaux(t.taux) })
      reparti = r2(reparti + montant)
    }
  }
  if (Math.abs(total - reparti) > 0.004) lignes.push({ id: uid(), libelle: x.description || nom, montant: r2(total - reparti), compte: x.compte, codeTva: '' })

  const achat = creerAchat({
    contactId: contact.id, date, echeance: x.echeance || date, titre: x.description || x.categorie || '',
    numeroFournisseur: x.numero || '', reference: (x.reference || '').replace(/\s/g, ''), iban: x.iban || '',
    piece: await cheminAbsolu(p), pieceId: p.id, lignes,
  })
  enregistrerAchat(achat)
  // Payé comptant : soldé directement en caisse. Carte / TWINT / virement : rapproché ensuite depuis la banque.
  if (x.moyenPaiement === 'especes') achat.paiements.push({ id: uid(), date, montant: total, compte: '1000' })
  p.achatId = achat.id
  p.statut = 'comptabilise'
  return achat
}

/** Relevé bancaire lu par l'IA → mouvements importés dans le compte bancaire correspondant (par IBAN). */
export function importerRelevePiece(p, compteBancaireId = null) {
  const r = p.extraction?.releve
  if (!r?.mouvements?.length) throw new Error('Aucun mouvement lu sur ce relevé.')
  const iban = normaliserIban(r.iban || p.extraction.iban)
  const banque = compteBancaireId
    ? state.comptesBancaires.find((b) => b.id === compteBancaireId)
    : state.comptesBancaires.find((b) => iban && [normaliserIban(b.iban), normaliserIban(b.qrIban)].includes(iban))
  if (!banque) throw new Error(`IBAN ${iban || 'non lu'} inconnu : choisis le compte bancaire de ce relevé.`)
  const tx = r.mouvements.filter((m) => m.date && m.montant).map((m) => ({
    date: m.date.slice(0, 10), valeur: m.date.slice(0, 10), montant: r2(m.montant), libelle: m.libelle, contrepartie: '', reference: '', refBanque: '', source: 'pdf', pieceId: p.id,
  }))
  const res = importerTransactions(banque.id, tx, p.nom)
  p.releveImportId = state.imports.at(-1)?.id
  p.statut = 'releve'
  // Le solde final du relevé sert au contrôle banque / comptabilité
  if (r.soldeFinal != null && r.dateFin && (!banque.releve || r.dateFin >= banque.releve.date)) banque.releve = { solde: r2(r.soldeFinal), date: r.dateFin.slice(0, 10) }
  return { ...res, banque }
}

/** Quittance : jointe à la facture fournisseur correspondante (même montant, même émetteur si possible). */
export async function joindreJustificatif(p) {
  const x = p.extraction
  const n = normNom(x.fournisseur)
  const candidats = state.achats.filter((a) => a.statut === 'enregistre' && Math.abs((calculs.value.get(a.id)?.total || 0) - x.montantTTC) < 0.01)
    .sort((a, b) => (normNom(nomContact(contactDe(b))).includes(n) ? 1 : 0) - (normNom(nomContact(contactDe(a))).includes(n) ? 1 : 0))
  const a = candidats[0]
  p.statut = 'classe'
  if (!a) return null
  a.justificatifs = [...(a.justificatifs || []), await cheminAbsolu(p)]
  p.lienAchatId = a.id
  return a
}

/** Applique l'action proposée pour une pièce analysée. */
export async function traiterPiece(p, options = {}) {
  const action = p.extraction?.action
  if (action === 'comptabiliser_achat') return { action, achat: await comptabiliserPiece(p) }
  if (action === 'importer_releve') return { action, ...importerRelevePiece(p, options.compteBancaireId) }
  if (action === 'justificatif_paiement') return { action, achat: await joindreJustificatif(p) }
  p.statut = 'classe'
  return { action: 'classer' }
}

// ── Justificatifs des débits bancaires ──────────────
// Les salaires, les frais et intérêts bancaires, les virements internes et le paiement de dettes (TVA, AVS…)
// sont justifiés par les fiches, le relevé ou la pièce d'origine ; les autres charges et les achats d'immobilisations demandent une pièce.
export function justificatifRequis(compte) {
  if (/^1[5-7]/.test(compte)) return true
  const c = comptesIdx.value.get(compte)
  return c?.type === 'charge' && !/^(5[0-6]|69)/.test(compte)
}

/** Ce qui manque pour un mouvement bancaire, ou null s'il est justifié. */
export function manqueJustificatif(t) {
  if (t.montant >= 0 || t.statut === 'ignoree' || t.justificatifId) return null
  if (t.statut === 'ouverte') return 'non rapproché'
  for (const a of t.allocations || []) {
    if (a.type === 'achat') {
      const x = achatsIdx.value.get(a.id)
      if (x && !x.reprise && !x.piece && !x.justificatifs?.length) return 'facture sans pièce'
    } else if (a.type === 'compte' && justificatifRequis(a.compte)) return 'sans pièce'
  }
  return null
}

export const debitsSansJustificatif = (du, au) => state.transactions
  .filter((t) => t.date >= du && t.date <= au)
  .map((t) => ({ t, manque: manqueJustificatif(t) }))
  .filter((x) => x.manque)
  .sort((a, b) => (a.t.date < b.t.date ? 1 : -1))

// ── Contrôles automatiques ──────────────────────────
// gravite : 'erreur' (à corriger), 'attention' (à vérifier), 'info'
export function controler(du, au) {
  const res = []
  const ajouter = (gravite, titre, detail, lien = null) => res.push({ id: uid(), gravite, titre, detail, lien })

  const mv = mouvements(du, au)
  let debit = 0, credit = 0
  for (const m of mv.values()) { debit += m.debit; credit += m.credit }
  if (Math.abs(debit - credit) > 0.01) ajouter('erreur', 'Journal déséquilibré', `Débit ${chf(debit)} ≠ crédit ${chf(credit)}.`, { route: 'compta', params: { onglet: 'balance' } })

  const inconnus = [...mouvements(null, au).keys()].filter((n) => !comptesIdx.value.has(n))
  if (inconnus.length) ajouter('erreur', 'Comptes absents du plan comptable', inconnus.join(', '), { route: 'parametres', params: { onglet: 'comptes' } })

  const b = bilan(state.parametres.exercice.debut, au)
  if (Math.abs(b.ecart) > 0.01) ajouter('erreur', 'Bilan déséquilibré', `Écart de ${chf(b.ecart)}.`, { route: 'compta', params: { onglet: 'bilan' } })

  // Comptes de bilan avec un solde « à l'envers »
  for (const [n, m] of mouvements(null, au)) {
    const c = comptesIdx.value.get(n)
    if (!c || Math.abs(m.solde) < 0.01) continue
    if (n === '1000' && m.solde < 0) ajouter('erreur', 'Caisse négative', `Le compte 1000 est à ${chf(m.solde)} : il manque des encaissements ou une dépense est en double.`, { route: 'compta', params: { onglet: 'grandlivre' } })
    else if (c.type === 'actif' && m.solde < 0 && !['1109'].includes(n)) ajouter('attention', `Solde créditeur sur un compte d'actif (${n})`, `${c.nom} : ${chf(m.solde)}.`)
    else if (c.type === 'passif' && m.solde > 0 && !['2979', '9100'].includes(n)) ajouter('attention', `Solde débiteur sur un compte de passif (${n})`, `${c.nom} : ${chf(m.solde)}.`)
  }

  // Banque
  for (const bq of state.comptesBancaires) {
    const ouvertes = state.transactions.filter((t) => t.compteBancaireId === bq.id && t.statut === 'ouverte' && t.date <= au)
    if (ouvertes.length) ajouter('attention', `${ouvertes.length} mouvement(s) bancaire(s) non rapproché(s)`, `${bq.nom} : ${chf(ouvertes.reduce((s, t) => s + t.montant, 0))} au total.`, { route: 'banque' })
    if (bq.releve && bq.releve.date <= au) {
      const ecart = r2(soldeCompte(bq.compte, bq.releve.date) - bq.releve.solde)
      if (Math.abs(ecart) > 0.004) ajouter('erreur', `Écart banque / comptabilité (${bq.nom})`, `Au ${dateCH(bq.releve.date)} : comptabilité ${chf(soldeCompte(bq.compte, bq.releve.date))}, relevé ${chf(bq.releve.solde)}, écart ${chf(ecart)}.`, { route: 'banque' })
    }
  }

  // Débiteurs et créanciers
  const retard = state.documents.filter((d) => d.type === 'facture' && d.statut === 'emis' && d.echeance < addDays(au, -60) && (calculs.value.get(d.id)?.solde || 0) > 0.004)
  if (retard.length) ajouter('attention', `${retard.length} facture(s) impayée(s) depuis plus de 60 jours`, `Total ${chf(retard.reduce((s, d) => s + calculs.value.get(d.id).solde, 0))} — risque de perte : envisager un ducroire (1109).`, { route: 'ventes', params: { onglet: 'facture', filtre: 'En retard' } })
  const brouillons = state.documents.filter((d) => d.type === 'facture' && d.statut === 'brouillon' && d.date <= au)
  if (brouillons.length) ajouter('info', `${brouillons.length} facture(s) en brouillon`, 'Non comptabilisées tant qu\'elles ne sont pas émises.', { route: 'ventes', params: { onglet: 'facture', filtre: 'Brouillon' } })
  const sansPiece = state.achats.filter((a) => a.statut === 'enregistre' && !a.reprise && !a.piece && a.date >= du && a.date <= au)
  if (sansPiece.length) ajouter('attention', `${sansPiece.length} facture(s) fournisseur sans pièce jointe`, 'Chaque écriture doit être justifiée par une pièce (conservation 10 ans).', { route: 'achats' })

  // Doublons d'achats
  const vus = new Map()
  for (const a of state.achats.filter((x) => x.statut === 'enregistre' && x.date >= du && x.date <= au)) {
    const cle = `${a.contactId}|${calculs.value.get(a.id)?.total}|${a.numeroFournisseur || a.date}`
    if (vus.has(cle)) ajouter('attention', 'Facture fournisseur possiblement saisie deux fois', `${vus.get(cle).numero} et ${a.numero} — ${nomContact(contactDe(a))}, ${chf(calculs.value.get(a.id).total)}.`, { route: 'achats', params: { id: a.id } })
    else vus.set(cle, a)
  }

  // TVA
  if (state.parametres.tva.assujetti) {
    for (const y of new Set([du.slice(0, 4), au.slice(0, 4)])) {
      for (const p of periodesTva(y)) {
        if (p.au > au || p.au < du || p.au >= today()) continue
        const d = decompteTva(p.du, p.au)
        const fait = state.decomptesTva.find((x) => x.periode === p.id)
        if (d.ecritures.length && !fait) ajouter('attention', `Décompte TVA non comptabilisé : ${p.libelle}`, `Solde ${chf(d.solde)}.`, { route: 'tva' })
        else if (fait && Math.abs(fait.solde - d.solde) > 0.01) ajouter('erreur', `Décompte TVA modifié après comptabilisation : ${p.libelle}`, `Comptabilisé ${chf(fait.solde)}, actuel ${chf(d.solde)}. Une pièce de la période a changé.`, { route: 'tva' })
      }
    }
  }

  // Salaires
  if (state.employes.length) {
    const nonValidees = state.fichesSalaire.filter((f) => f.statut !== 'valide' && f.periode >= du.slice(0, 7) && f.periode <= au.slice(0, 7) && `${f.periode}-28` < today())
    if (nonValidees.length) ajouter('attention', `${nonValidees.length} fiche(s) de salaire non validée(s)`, 'Les salaires ne sont comptabilisés qu\'à la validation.', { route: 'salaires' })
    const aPayer = soldeCompte(state.parametres.salaires.comptes.aPayer, au)
    if (aPayer < -0.01) ajouter('info', 'Salaires nets non versés', `${chf(-aPayer)} sur le compte ${state.parametres.salaires.comptes.aPayer} : rapproche les virements de salaire.`, { route: 'banque' })
  }

  const sansJustif = debitsSansJustificatif(du, au)
  if (sansJustif.length) ajouter('attention', `${sansJustif.length} débit(s) bancaire(s) sans justificatif`, `Total ${chf(sansJustif.reduce((s, x) => s + x.t.montant, 0))}. Fish peut les chercher dans tes mails.`, { route: 'ia', params: { onglet: 'traitement' } })

  // Pièces
  const enAttente = state.pieces.filter((p) => ['a_traiter', 'analyse'].includes(statutPiece(p)))
  if (enAttente.length) ajouter('info', `${enAttente.length} pièce(s) déposée(s) non comptabilisée(s)`, 'À analyser ou à comptabiliser.', { route: 'ia', params: { onglet: 'pieces' } })

  const ordre = { erreur: 0, attention: 1, info: 2 }
  return res.sort((a, b) => ordre[a.gravite] - ordre[b.gravite])
}

// ── Bouclement annuel ───────────────────────────────
export function checklistBouclement(du, au) {
  const ecrituresSur = (prefixes) => journal.value.some((e) => e.date >= du && e.date <= au && e.lignes.some((l) => prefixes.some((p) => l.compte.startsWith(p))))
  const anomalies = controler(du, au)
  const a = (motif) => anomalies.filter((x) => motif.test(x.titre))
  const immos = [...mouvements(null, au)].filter(([n, m]) => /^1[5-7]/.test(n) && m.solde > 0.01)
  const stocks = [...mouvements(null, au)].some(([n, m]) => /^12/.test(n) && Math.abs(m.solde) > 0.01)
  const etat = (ok, attention = false) => (ok ? 'ok' : attention ? 'attention' : 'a_faire')

  return [
    { titre: 'Mouvements bancaires tous rapprochés', etat: etat(!a(/non rapproché/).length), detail: a(/non rapproché/).map((x) => x.titre).join(' · '), lien: { route: 'banque' } },
    { titre: 'Soldes bancaires conformes aux relevés au ' + dateCH(au), etat: state.comptesBancaires.every((b) => b.releve?.date >= au) ? etat(!a(/Écart banque/).length) : 'manuel', detail: a(/Écart banque/).map((x) => x.detail).join(' · ') || 'Importe le relevé camt.053 du 31.12 pour contrôler.', lien: { route: 'banque' } },
    { titre: 'Caisse : solde réel compté et concordant', etat: etat(!a(/Caisse négative/).length && soldeCompte('1000', au) >= 0, true), detail: `Solde comptable de la caisse : ${chf(soldeCompte('1000', au))}. Compare avec le comptage physique.` },
    { titre: 'Factures clients ouvertes vérifiées (ducroire)', etat: etat(!a(/impayée/).length, true), detail: a(/impayée/).map((x) => x.detail).join(' · ') || 'Aucune créance douteuse.', lien: { route: 'ventes', params: { onglet: 'facture', filtre: 'ouvertes' } } },
    { titre: 'Factures fournisseurs reçues en fin d\'année saisies', etat: 'manuel', detail: 'Toute facture datée de l\'exercice, même reçue en janvier, doit être enregistrée à sa date.', lien: { route: 'achats' } },
    { titre: 'Toutes les pièces justificatives jointes', etat: etat(!a(/sans pièce|sans justificatif|pièce\(s\) déposée/).length, true), detail: a(/sans pièce|sans justificatif|pièce\(s\) déposée/).map((x) => x.titre).join(' · '), lien: { route: 'ia', params: { onglet: 'traitement' } } },
    { titre: 'Décomptes TVA comptabilisés et concordants', etat: etat(!a(/Décompte TVA/).length), detail: a(/Décompte TVA/).map((x) => x.titre).join(' · '), lien: { route: 'tva' } },
    { titre: 'Salaires validés et versés', etat: etat(!a(/salaire/i).length, true), detail: a(/salaire/i).map((x) => x.titre).join(' · '), lien: { route: 'salaires' } },
    { titre: 'Amortissements comptabilisés', etat: immos.length ? etat(ecrituresSur(['6800']), false) : 'ok', detail: immos.length ? `Immobilisations : ${immos.map(([n, m]) => `${n} ${chf(m.solde)}`).join(', ')}.` : 'Aucune immobilisation au bilan.' },
    { titre: 'Variation de stock / inventaire au 31.12', etat: stocks ? etat(ecrituresSur(['12']), true) : 'manuel', detail: 'Inventaire physique valorisé au prix de revient, écriture de variation de stock (12xx contre 4xxx).' },
    { titre: 'Régularisations (actifs et passifs transitoires)', etat: etat(ecrituresSur(['1300', '2300']), true), detail: 'Charges payées d\'avance, produits à recevoir, charges à payer (ex. fiduciaire, électricité de décembre).' },
    { titre: 'Provisions et impôts directs estimés', etat: etat(ecrituresSur(['2600', '8900']), true), detail: 'Estimation des impôts sur le bénéfice et le capital de l\'exercice.' },
    { titre: 'Contrôle de cohérence sans erreur', etat: etat(!anomalies.some((x) => x.gravite === 'erreur')), detail: anomalies.filter((x) => x.gravite === 'erreur').map((x) => x.titre).join(' · '), lien: { route: 'ia', params: { onglet: 'controle' } } },
  ]
}

// ── Résumé comptable envoyé à l'IA ──────────────────
export function resumeComptable(du, au) {
  const court = modeConfidentiel() // mémoire plus petite de l'IA locale
  const E = state.entreprise
  const anneePrec = (iso) => `${+iso.slice(0, 4) - 1}${iso.slice(4)}`
  const mvN = mouvements(du, au), mvN1 = mouvements(anneePrec(du), anneePrec(au)), cumul = mouvements(null, au)
  const comptes = [...new Set([...cumul.keys(), ...mvN1.keys()])].sort().map((n) => {
    const c = comptesIdx.value.get(n)
    const estBilan = ['actif', 'passif'].includes(c?.type)
    return `${n} ${c?.nom || '?'} [${c?.type || '?'}] : ${estBilan ? 'solde ' + chf(cumul.get(n)?.solde || 0) : 'période ' + chf(mvN.get(n)?.solde || 0)} | N-1 ${chf(mvN1.get(n)?.solde || 0)}`
  })
  const r = compteResultat(du, au), b = bilan(state.parametres.exercice.debut, au)
  const grosses = journal.value.filter((e) => e.date >= du && e.date <= au)
    .map((e) => ({ e, m: e.lignes.reduce((s, l) => s + l.debit, 0) }))
    .sort((x, y) => y.m - x.m).slice(0, court ? 12 : 40)
    .map(({ e, m }) => `${e.date} ${e.piece || ''} « ${e.libelle} » ${chf(m)} : ${e.lignes.map((l) => `${l.compte} ${l.debit ? 'D' : 'C'} ${chf(l.debit || l.credit)}`).join(', ')}`)
  const fiches = state.fichesSalaire.filter((f) => f.statut === 'valide' && f.periode >= du.slice(0, 7) && f.periode <= au.slice(0, 7))
  return `ENTREPRISE : ${E.nom}, ${E.localite}. TVA : ${state.parametres.tva.assujetti ? `assujetti, méthode ${state.parametres.tva.methode}` : 'non assujetti'}. Monnaie CHF.
PÉRIODE ANALYSÉE : ${du} au ${au} (exercice ${state.parametres.exercice.debut} – ${state.parametres.exercice.fin}).
RÉSULTAT : produits ${chf(r.totalProduits)}, charges ${chf(r.totalCharges)}, résultat ${chf(r.resultat)}.
BILAN AU ${au} : actifs ${chf(b.totalActifs)}, passifs ${chf(b.totalPassifs)}, écart ${chf(b.ecart)}.
SALAIRES : ${fiches.length} fiche(s) validée(s), brut ${chf(fiches.reduce((s, f) => s + calculsFiches.value.get(f.id).brut, 0))}.

COMPTES (actif/passif : solde cumulé au ${au} ; charges/produits : mouvement de la période ; N-1 : même période l'année précédente ; signe + = débiteur) :
${comptes.join('\n')}

PLUS GROSSES ÉCRITURES DE LA PÉRIODE :
${grosses.join('\n')}

CONTRÔLES AUTOMATIQUES DÉJÀ DÉTECTÉS :
${controler(du, au).map((c) => `[${c.gravite}] ${c.titre} — ${c.detail}`).join('\n') || 'aucun'}${memoireIA({ court })}`
}

const SYSTEME_CONTROLE = `Tu es un expert-comptable suisse (fiduciaire) qui révise la comptabilité d'une PME tenue selon le plan comptable PME suisse et le Code des obligations.
Tu reçois un résumé chiffré. Signale ce qu'un réviseur relèverait : incohérences, soldes anormaux, variations inexpliquées par rapport à N-1, risques TVA (impôt préalable, taux), charges privées possibles, écritures manquantes de bouclement, comptes mal utilisés.
Base-toi uniquement sur les chiffres fournis ; quand une conclusion dépend d'une information absente, dis-le dans le constat au lieu de supposer. Rédige en français, de façon concise et concrète, avec les numéros de compte et les montants.`

const SCHEMA_CONTROLE = {
  type: 'object', additionalProperties: false, required: ['synthese', 'constats'],
  properties: {
    synthese: { type: 'string', description: '3 à 5 phrases : état général de la comptabilité' },
    constats: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['gravite', 'titre', 'explication', 'action', 'comptes'],
        properties: {
          gravite: { type: 'string', enum: ['erreur', 'attention', 'info'] },
          titre: { type: 'string' }, explication: { type: 'string' }, action: { type: 'string' },
          comptes: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
}

export const analyseIA = (du, au) => demanderJSON({
  systeme: SYSTEME_CONTROLE,
  contenu: [{ type: 'text', text: resumeComptable(du, au) + '\n\nRévise cette comptabilité.' }],
  schema: SCHEMA_CONTROLE,
  effort: 'high',
})

const SCHEMA_BOUCLEMENT = {
  type: 'object', additionalProperties: false, required: ['commentaire', 'ecritures'],
  properties: {
    commentaire: { type: 'string' },
    ecritures: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['libelle', 'debit', 'credit', 'montant', 'justification', 'certitude'],
        properties: {
          libelle: { type: 'string' }, debit: { type: 'string' }, credit: { type: 'string' },
          montant: { type: 'number' }, justification: { type: 'string' },
          certitude: { type: 'string', enum: ['calcul', 'estimation', 'a_confirmer'] },
        },
      },
    },
  },
}

export async function proposerBouclement(du, au, notes) {
  const r = await demanderJSON({
    systeme: SYSTEME_CONTROLE,
    contenu: [{ type: 'text', text: `${resumeComptable(du, au)}

INFORMATIONS DU GÉRANT POUR LE BOUCLEMENT :
${notes || '(aucune)'}

Propose les écritures de bouclement au ${au} : amortissements (taux fiscaux AFC usuels, méthode dégressive sauf indication), régularisations, variation de stock, provisions, impôts estimés.
N'utilise que des numéros de comptes existant dans la liste. Si un montant ne peut pas être calculé avec ces données, propose-le avec certitude « a_confirmer » et explique ce qu'il faut vérifier.` }],
    schema: SCHEMA_BOUCLEMENT,
    effort: 'high',
  })
  r.ecritures = r.ecritures.map((e) => ({ ...e, id: uid(), montant: r2(e.montant), retenue: e.certitude === 'calcul', valide: comptesIdx.value.has(e.debit) && comptesIdx.value.has(e.credit) && e.debit !== e.credit && e.montant > 0 }))
  return r
}

export const SYSTEME_QUESTIONS = `Tu es l'assistant comptable intégré au logiciel Fish d'une PME suisse. Tu réponds aux questions du gérant sur sa comptabilité à partir du résumé fourni (plan comptable PME suisse, TVA suisse, salaires suisses).
Réponds en français, brièvement et concrètement, avec les comptes et montants concernés. Si la réponse demande une donnée absente du résumé, dis laquelle. Pour une écriture à passer, donne débit, crédit, montant et libellé.`

