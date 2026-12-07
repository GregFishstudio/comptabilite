// Assistant comptable : traitement d'un dossier de documents en vrac, de la lecture jusqu'aux relations bancaires.
// Les fichiers d'origine ne sont jamais déplacés ni modifiés : Fish en garde une copie.
import { readDir, readFile } from '@tauri-apps/plugin-fs'
import { open } from '@tauri-apps/plugin-dialog'
import { state, calculs, contactDe, rapprocher, rapprochementAutomatique, comptesIdx, codesTva, documentsIdx, achatsIdx } from '../store.js'
import { ajouterPieceOctets, analyserPiece, statutPiece, doublonsPiece, traiterPiece, controler, analyseIA } from './controle.js'
import { demanderJSON, TYPES_PIECES, modeConfidentiel } from './ia.js'
import { recupererFactures, chercherDansMails, lierJustificatifs } from './mail.js'
import { debitsSansJustificatif } from './controle.js'
import { uid, chf, today, nomContact } from './format.js'

// ── Dossier source ──────────────────────────────────
export async function choisirDossierSource() {
  const d = await open({ directory: true, title: 'Dossier contenant tes documents (quittances, scans, relevés…)' })
  if (d) state.ia.dossier = d
  return d
}

const extension = (nom) => (nom.split('.').pop() || '').toLowerCase()

async function listerFichiers(dossier, profondeur = 0, res = { pris: [], nonPris: [] }) {
  if (profondeur > 8) return res
  for (const e of await readDir(dossier)) {
    if (e.name.startsWith('.') || e.name.startsWith('~$')) continue
    const chemin = `${dossier}/${e.name}`
    if (e.isDirectory) await listerFichiers(chemin, profondeur + 1, res)
    else if (e.isFile) (TYPES_PIECES[extension(e.name)] ? res.pris : res.nonPris).push({ chemin, nom: e.name })
  }
  return res
}

export async function empreinte(octets) {
  const h = await crypto.subtle.digest('SHA-256', octets)
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Importe les nouveaux fichiers du dossier (un fichier déjà vu, même renommé ou déplacé, est reconnu à son contenu). */
export async function scannerDossier(dossier, progression = () => {}) {
  let liste
  try { liste = await listerFichiers(dossier) } catch (e) {
    throw new Error(`Impossible de lire le dossier « ${dossier} » (${e}). Choisis-le à nouveau avec le bouton « Choisir ».`)
  }
  const connues = new Set(state.pieces.map((p) => p.hash).filter(Boolean))
  let nouveaux = 0, dejaConnus = 0
  for (const [i, f] of liste.pris.entries()) {
    progression(`Lecture du dossier : ${i + 1} / ${liste.pris.length}`)
    const octets = await readFile(f.chemin)
    const hash = await empreinte(octets)
    if (connues.has(hash)) { dejaConnus++; continue }
    connues.add(hash)
    await ajouterPieceOctets(f.nom, octets, { source: f.chemin, hash })
    nouveaux++
  }
  state.ia.dernierScan = new Date().toISOString()
  return { trouves: liste.pris.length, nouveaux, dejaConnus, nonPris: liste.nonPris.map((f) => f.nom) }
}

// Lecture IA de plusieurs pièces, 3 en parallèle
export async function analyserPieces(pieces, progression = () => {}) {
  const file = [...pieces]
  let faits = 0, erreurs = 0
  await Promise.all([0, 1, 2].map(async () => {
    while (file.length) {
      const p = file.shift()
      try { await analyserPiece(p) } catch { erreurs++ }
      progression(`Lecture des documents : ${++faits} / ${pieces.length}`)
    }
  }))
  return { analysees: faits - erreurs, erreurs }
}

// Une pièce est « sûre » si elle peut être traitée sans relecture humaine
export function raisonsDeVerifier(p) {
  const x = p.extraction
  if (!x) return ['non lue']
  const r = []
  if (x.aRelire) r.push('lu par l\'IA locale : vérifie le compte et les montants')
  if (x.confiance !== 'haute') r.push(`lecture ${x.confiance}`)
  if (x.remarques) r.push(x.remarques)
  if (x.action === 'comptabiliser_achat') {
    if ((x.devise || 'CHF') !== 'CHF') r.push(`montant en ${x.devise}`)
    if (!(x.montantTTC > 0)) r.push('montant manquant')
    if (!x.date) r.push('date manquante')
    const d = doublonsPiece(p)
    if (d.length) r.push(`doublon possible : ${d.join(', ')}`)
  }
  if (x.action === 'importer_releve') {
    if (!x.releve?.mouvements?.length) r.push('aucun mouvement lu')
    const iban = String(x.releve?.iban || x.iban || '').replace(/\s/g, '').toUpperCase()
    if (!state.comptesBancaires.some((b) => iban && [b.iban, b.qrIban].map((v) => String(v || '').replace(/\s/g, '').toUpperCase()).includes(iban))) r.push('compte bancaire du relevé non reconnu')
  }
  return r
}

// Doublon certain : même fournisseur, même date, même montant qu'une pièce déjà comptabilisée
function estDoublonCertain(p) {
  const x = p.extraction
  if (x?.action !== 'comptabiliser_achat') return false
  return state.pieces.some((q) => q.id !== p.id && statutPiece(q) === 'comptabilise' && q.extraction
    && q.extraction.date === x.date && Math.abs(q.extraction.montantTTC - x.montantTTC) < 0.01
    && String(q.extraction.fournisseur).toLowerCase() === String(x.fournisseur).toLowerCase())
}

// ── Relations bancaires proposées par l'IA ──────────
const SCHEMA_RAPPROCHEMENT = {
  type: 'object', additionalProperties: false, required: ['propositions'],
  properties: {
    propositions: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['transaction', 'type', 'cible', 'codeTva', 'libelle', 'confiance', 'raison', 'justificatifManquant'],
        properties: {
          transaction: { type: 'string', description: 'Identifiant T… du mouvement' },
          type: { type: 'string', enum: ['achat', 'facture', 'compte', 'aucune'] },
          cible: { type: 'string', description: 'Identifiant A… ou F… de la pièce, numéro de compte pour « compte », vide pour « aucune »' },
          codeTva: { type: 'string', description: 'Code TVA pour « compte », sinon vide' },
          libelle: { type: 'string' },
          confiance: { type: 'string', enum: ['haute', 'moyenne', 'basse'] },
          raison: { type: 'string' },
          justificatifManquant: { type: 'boolean', description: 'Vrai si une pièce justificative devrait exister mais est introuvable' },
        },
      },
    },
  },
}

const SYSTEME_RAPPROCHEMENT = `Tu es expert-comptable suisse. Tu relies chaque mouvement bancaire non rapproché d'une PME à sa pièce comptable.
Pour chaque mouvement, choisis :
- « achat » (une facture fournisseur ouverte A…) ou « facture » (une facture client ouverte F…) si le montant correspond exactement et que le nom, la date ou la référence le confirment ;
- « compte » si aucune pièce n'est attendue (frais bancaires, intérêts, salaire versé → 2290, paiement TVA à l'AFC → 2201, cotisations sociales → 2270, impôt à la source → 2279, prélèvement privé du gérant, virement entre comptes) : donne le numéro de compte du plan fourni, et un code TVA seulement si la dépense en contient ;
- « aucune » si tu ne peux pas conclure.
Une dépense qui devrait avoir une facture ou un ticket (achat de marchandise, restaurant, carburant…) mais sans pièce correspondante : type « compte » avec le compte de charge probable, confiance « basse » et justificatifManquant = vrai.
N'invente aucun identifiant ; une pièce ne peut servir qu'une fois.`

export async function proposerRapprochements(progression = () => {}) {
  const ouvertes = state.transactions.filter((t) => t.statut === 'ouverte')
  const deja = new Set((state.ia.propositions || []).map((p) => p.txId))
  const aTraiter = ouvertes.filter((t) => !deja.has(t.id))
  if (!aTraiter.length) return []
  const achats = state.achats.filter((a) => a.statut === 'enregistre' && (calculs.value.get(a.id)?.solde || 0) > 0.004)
  const factures = state.documents.filter((d) => d.type === 'facture' && d.statut === 'emis' && (calculs.value.get(d.id)?.solde || 0) > 0.004)
  const refsA = achats.map((a, i) => [`A${i + 1}`, a]), refsF = factures.map((d, i) => [`F${i + 1}`, d])
  const comptes = state.comptes.filter((c) => c.actif !== false).map((c) => `${c.numero} ${c.nom}`).join('\n')
  const codes = state.codesTva.filter((c) => c.actif !== false).map((c) => `${c.id} (${c.type} ${c.taux} %)`).join(', ')
  const regles = state.regles.map((r) => `« ${r.texte} » → ${r.compte}${r.codeTva ? ' ' + r.codeTva : ''}`).join('\n') || 'aucune'

  const res = []
  const taille = modeConfidentiel() ? 15 : 60 // lots plus petits pour l'IA locale
  for (let i = 0; i < aTraiter.length; i += taille) {
    const lot = aTraiter.slice(i, i + taille)
    progression(`Relations bancaires : ${Math.min(i + taille, aTraiter.length)} / ${aTraiter.length} mouvements`)
    const refsT = lot.map((t, j) => [`T${j + 1}`, t])
    const texte = `MOUVEMENTS À RELIER :
${refsT.map(([r, t]) => `${r} | ${t.date} | ${chf(t.montant)} | ${[t.contrepartie, t.libelle, t.reference].filter(Boolean).join(' · ')}`).join('\n')}

FACTURES FOURNISSEURS OUVERTES :
${refsA.map(([r, a]) => `${r} | ${a.date} | solde ${chf(calculs.value.get(a.id).solde)} | ${nomContact(contactDe(a))} | ${a.titre || ''} ${a.numeroFournisseur || ''}`).join('\n') || 'aucune'}

FACTURES CLIENTS OUVERTES :
${refsF.map(([r, d]) => `${r} | ${d.numero} | échéance ${d.echeance} | solde ${chf(calculs.value.get(d.id).solde)} | ${nomContact(contactDe(d))}`).join('\n') || 'aucune'}

RÈGLES DÉJÀ APPRISES :
${regles}

PLAN COMPTABLE :
${comptes}

CODES TVA : ${codes}`
    const r = await demanderJSON({ systeme: SYSTEME_RAPPROCHEMENT, contenu: [{ type: 'text', text: texte }], schema: SCHEMA_RAPPROCHEMENT, effort: 'medium', tache: 'banque' })
    const tx = new Map(refsT), ach = new Map(refsA), fac = new Map(refsF)
    for (const p of r.propositions) {
      const t = tx.get(p.transaction)
      if (!t || p.type === 'aucune') continue
      const prop = { id: uid(), txId: t.id, type: p.type, libelle: p.libelle, confiance: p.confiance, raison: p.raison, justificatifManquant: p.justificatifManquant, valide: true, probleme: '' }
      if (p.type === 'achat' || p.type === 'facture') {
        const cible = (p.type === 'achat' ? ach : fac).get(p.cible)
        if (!cible) continue
        prop.cibleId = cible.id
        if (Math.abs(calculs.value.get(cible.id).solde - Math.abs(t.montant)) > 0.05) prop.probleme = 'montant différent du solde de la pièce'
        if ((p.type === 'achat') !== (t.montant < 0)) { prop.valide = false; prop.probleme = 'sens du mouvement incohérent' }
      } else {
        if (!comptesIdx.value.has(p.cible)) { prop.valide = false; prop.probleme = `compte ${p.cible} inexistant` }
        prop.compte = p.cible
        const code = codesTva.value.get(p.codeTva)
        prop.codeTva = code && (code.type === 'vente') === (t.montant > 0) ? p.codeTva : ''
      }
      prop.retenue = prop.valide && !prop.probleme && p.confiance === 'haute'
      res.push(prop)
    }
  }
  state.ia.propositions = [...(state.ia.propositions || []), ...res]
  return res
}

export function libelleProposition(p) {
  if (p.type === 'achat') { const a = achatsIdx.value.get(p.cibleId); return a ? `Facture fournisseur ${a.numero} — ${nomContact(contactDe(a))}` : '(pièce supprimée)' }
  if (p.type === 'facture') { const d = documentsIdx.value.get(p.cibleId); return d ? `Facture ${d.numero} — ${nomContact(contactDe(d))}` : '(pièce supprimée)' }
  return `${p.compte} ${comptesIdx.value.get(p.compte)?.nom || ''}${p.codeTva ? ' · ' + p.codeTva : ''}`
}

/** Applique les propositions retenues ; renvoie le nombre de mouvements rapprochés. */
export function appliquerPropositions(liste) {
  let n = 0
  for (const p of liste) {
    const tx = state.transactions.find((t) => t.id === p.txId)
    if (!tx || tx.statut !== 'ouverte') continue
    if (p.type === 'compte') rapprocher(tx, [{ type: 'compte', compte: p.compte, codeTva: p.codeTva, libelle: p.libelle, montant: tx.montant }])
    else {
      const cible = calculs.value.get(p.cibleId)
      if (!cible) continue
      rapprocher(tx, [{ type: p.type === 'achat' ? 'achat' : 'document', id: p.cibleId, montant: tx.montant }])
    }
    n++
  }
  const ids = new Set(liste.map((p) => p.id))
  state.ia.propositions = (state.ia.propositions || []).filter((p) => !ids.has(p.id))
  return n
}

// Propositions encore pertinentes (mouvement toujours ouvert)
export const propositionsEnAttente = () => (state.ia.propositions || []).filter((p) => state.transactions.find((t) => t.id === p.txId)?.statut === 'ouverte')

// ── Traitement complet ──────────────────────────────
/**
 * @param options { dossier, mail (factures reçues par mail), manquants (justificatifs cherchés dans les mails), auto (traiter les pièces sûres), rapprochementIA, revision }
 * @param suivi (etapes) => void — reçoit la liste des étapes à jour
 */
export async function lancerTraitement(options, suivi = () => {}) {
  const etapes = [
    { id: 'scan', titre: 'Lecture du dossier', etat: options.dossier ? 'attente' : 'saute' },
    { id: 'mail', titre: 'Factures reçues par mail', etat: options.mail ? 'attente' : 'saute' },
    { id: 'lecture', titre: 'Lecture des documents par l\'IA', etat: 'attente' },
    { id: 'tri', titre: 'Tri et traitement des documents sûrs', etat: 'attente' },
    { id: 'banque', titre: 'Relations bancaires (règles sûres)', etat: 'attente' },
    { id: 'manquants', titre: 'Justificatifs manquants cherchés dans les mails', etat: options.manquants ? 'attente' : 'saute' },
    { id: 'banqueIA', titre: 'Relations bancaires proposées par l\'IA', etat: options.rapprochementIA ? 'attente' : 'saute' },
    { id: 'controle', titre: 'Contrôles de cohérence', etat: 'attente' },
    { id: 'revision', titre: 'Révision par l\'expert IA', etat: options.revision ? 'attente' : 'saute' },
  ]
  const rapport = { debut: new Date().toISOString(), scan: null, lecture: null, traites: { achats: 0, releves: 0, mouvements: 0, justificatifs: 0, classes: 0, doublons: 0 }, rapprochesAuto: 0, mail: null, manquants: null, propositions: 0, anomalies: [], revision: null, erreurs: [] }
  const etape = async (id, f) => {
    const e = etapes.find((x) => x.id === id)
    if (e.etat === 'saute') return
    e.etat = 'encours'; suivi(etapes)
    try { await f((detail) => { e.detail = detail; suivi(etapes) }); e.etat = 'fait' } catch (err) { e.etat = 'erreur'; e.detail = err.message; rapport.erreurs.push(`${e.titre} : ${err.message}`) }
    suivi(etapes)
  }

  await etape('scan', async (p) => {
    rapport.scan = await scannerDossier(options.dossier, p)
    p(`${rapport.scan.nouveaux} nouveau(x) document(s), ${rapport.scan.dejaConnus} déjà connu(s)${rapport.scan.nonPris.length ? `, ${rapport.scan.nonPris.length} fichier(s) non pris en charge` : ''}`)
  })
  await etape('mail', async (p) => {
    rapport.mail = await recupererFactures(p)
    p(`${rapport.mail.mails} nouveau(x) mail(s), ${rapport.mail.retenus} avec facture probable, ${rapport.mail.nouvelles} nouveau(x) document(s)`)
  })
  await etape('lecture', async (p) => {
    const l = state.pieces.filter((x) => statutPiece(x) === 'a_traiter')
    if (!l.length) return p('Aucun document à lire')
    rapport.lecture = await analyserPieces(l, p)
    p(`${rapport.lecture.analysees} document(s) lu(s)${rapport.lecture.erreurs ? `, ${rapport.lecture.erreurs} en erreur` : ''}`)
  })
  await etape('tri', async (p) => {
    const T = rapport.traites
    // Relevés d'abord (ils apportent les mouvements bancaires), puis le reste
    const l = state.pieces.filter((x) => statutPiece(x) === 'analyse')
      .sort((a, b) => (b.extraction.action === 'importer_releve') - (a.extraction.action === 'importer_releve'))
    for (const x of l) {
      if (estDoublonCertain(x)) { x.statut = 'doublon'; T.doublons++; continue }
      if (!options.auto || raisonsDeVerifier(x).length) continue
      try {
        const r = await traiterPiece(x)
        if (r.action === 'comptabiliser_achat') T.achats++
        if (r.action === 'importer_releve') { T.releves++; T.mouvements += r.ajoutees }
        if (r.action === 'justificatif_paiement') T.justificatifs++
        if (r.action === 'classer') T.classes++
      } catch (err) { x.erreur = err.message }
    }
    p(`${T.achats} achat(s) comptabilisé(s), ${T.releves} relevé(s) (${T.mouvements} mouvements), ${T.justificatifs} quittance(s) jointe(s), ${T.classes} classé(s), ${T.doublons} doublon(s) écarté(s)`)
  })
  await etape('banque', async (p) => {
    rapport.rapprochesAuto = rapprochementAutomatique()
    p(`${rapport.rapprochesAuto} mouvement(s) relié(s) automatiquement`)
  })
  const fin = today(), debut = state.parametres.exercice.debut
  await etape('manquants', async (p) => {
    const r = await chercherDansMails(p)
    const aLire = r.nouvelles.filter((x) => statutPiece(x) === 'a_traiter')
    if (aLire.length) await analyserPieces(aLire, p)
    const lies = options.auto ? await lierJustificatifs() : 0
    if (lies) rapport.rapprochesAuto += rapprochementAutomatique()
    const restants = debitsSansJustificatif(debut, fin).length
    rapport.manquants = { cherches: r.cherches, mails: r.mails, pieces: r.nouvelles.length, lies, restants }
    p(`${r.cherches} débit(s) cherché(s), ${r.nouvelles.length} document(s) trouvé(s), ${lies} justificatif(s) relié(s) — ${restants} encore sans justificatif`)
  })
  await etape('banqueIA', async (p) => {
    rapport.propositions = (await proposerRapprochements(p)).length
    p(`${rapport.propositions} proposition(s) à valider`)
  })
  await etape('controle', async (p) => {
    rapport.anomalies = controler(debut, fin)
    p(`${rapport.anomalies.filter((a) => a.gravite === 'erreur').length} erreur(s), ${rapport.anomalies.filter((a) => a.gravite === 'attention').length} point(s) à vérifier`)
  })
  await etape('revision', async (p) => {
    rapport.revision = await analyseIA(debut, fin)
    p(`${rapport.revision.constats.length} constat(s)`)
  })
  rapport.fin = new Date().toISOString()
  state.ia.dernierRapport = rapport
  return rapport
}

