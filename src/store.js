// État global de l'application, persistance et actions métier.
import { reactive, computed, watch } from 'vue'
import { readTextFile, writeTextFile, mkdir, BaseDirectory } from '@tauri-apps/plugin-fs'
import { etatParDefaut, PLAN_COMPTABLE, CODES_TVA, NUMEROTATION } from './lib/defaults.js'
import { calculerVente, calculerAchat } from './lib/calcul.js'
import { attribuerNumero } from './lib/numbering.js'
import { r2, today, addDays, uid, nomContact } from './lib/format.js'
import { choisirReference, normaliserReference } from './lib/qrbill.js'

const FICHIER = 'compta_data.json'
const ANCIEN_FICHIER = 'colayco_data.json'
const base = { baseDir: BaseDirectory.AppLocalData }

export const state = reactive(etatParDefaut())
export const ui = reactive({
  pret: false,
  route: 'tableau',
  params: {},
  sauvegarde: '',     // heure de la dernière sauvegarde
  erreurSauvegarde: '',
  toast: null,
  migration: '',
  confirmation: null,
})

// ── Navigation & notifications ──────────────────────────
export function naviguer(route, params = {}) {
  ui.route = route
  ui.params = params
  document.querySelector('.content')?.scrollTo(0, 0)
}

let toastTimer
export function toast(message, type = 'ok') {
  ui.toast = { message, type }
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { ui.toast = null }, type === 'erreur' ? 5000 : 2500)
}

// Fenêtre de confirmation (remplace window.confirm). Résout true si l'utilisateur confirme.
// options : { titre, message, details: [], bouton, danger, motCle } — motCle : mot à retaper pour valider
export function confirmer(options) {
  if (typeof options === 'string') options = { message: options }
  if (ui.confirmation) ui.confirmation.resolve(false)
  return new Promise((resolve) => {
    ui.confirmation = { titre: 'Confirmation', bouton: 'Confirmer', danger: false, details: [], ...options, resolve }
  })
}

// ── Chargement / migration ──────────────────────────────
function fusionnerDefauts(cible, defauts) {
  for (const [k, v] of Object.entries(defauts)) {
    if (cible[k] === undefined) cible[k] = JSON.parse(JSON.stringify(v))
    else if (v && typeof v === 'object' && !Array.isArray(v) && cible[k] && typeof cible[k] === 'object') fusionnerDefauts(cible[k], v)
  }
  return cible
}

export const separerLocalite = (s) => {
  const m = String(s || '').trim().match(/^(?:CH-)?(\d{4,5})\s+(.+)$/)
  return m ? { npa: m[1], localite: m[2] } : { npa: '', localite: String(s || '').trim() }
}
export const separerRue = (s) => {
  const m = String(s || '').trim().match(/^(.*?)\s+(\d+[a-zA-Z]?)$/)
  return m ? { rue: m[1], numeroRue: m[2] } : { rue: String(s || '').trim(), numeroRue: '' }
}

function migrerAncien(d) {
  const e = etatParDefaut()
  const b = d.boutique || {}
  Object.assign(e.entreprise, {
    nom: b.nom || '', telephone: b.telephone || '', email: b.email || '',
    ...separerRue(b.adresse), ...separerLocalite(b.localite),
    tvaNumero: b.tvaNumero || '', ide: (b.tvaNumero || '').replace(/\s*(TVA|MWST|IVA)\s*$/i, ''),
    logo: b.logo || '',
  })
  e.comptesBancaires[0].iban = (b.iban || '').replace(/\s/g, '')
  if (b.conditions) e.parametres.documents.textes.devisPied = b.conditions
  if (b.conditionsPaiement) e.parametres.documents.textes.facturePied = b.conditionsPaiement

  if (d.woocommerce?.url) Object.assign(e.woocommerce, d.woocommerce, { actif: true })

  const c = d.config || {}
  if (c.metaux) e.atelier.metaux = c.metaux
  if (c.diamants) e.atelier.diamants = c.diamants.map((x, i) => ({ id: x.id ?? 200 + i, nom: x.nom || 'Diamant', taille: x.taille, prix: x.prix }))
  for (const k of ['cirePerdue', 'impression3d', 'perteMetal', 'tauxHoraire']) if (c[k] !== undefined) e.atelier[k] = c[k]
  if (c.dossierPDF) e.parametres.documents.dossierPDF = c.dossierPDF
  if (c.tvaMode) e.parametres.tva.prixTTC = c.tvaMode !== 'sus'
  if (c.tvaTaux === 0) e.parametres.tva.assujetti = false

  // Contacts (deux formats historiques)
  const idsContacts = new Map()
  ;(d.clients || []).forEach((cl, i) => {
    const id = uid()
    idsContacts.set(cl.id, id)
    const contact = {
      id, numero: String(i + 1).padStart(4, '0'), type: 'client',
      societe: '', civilite: cl.civilite || '', prenom: cl.prenom || '', nom: cl.nom || '',
      rue: cl.rue ?? '', numeroRue: cl.numero ?? '', npa: cl.npa ?? '', localite: cl.lieu ?? '', pays: 'CH',
      email: cl.email || '', telephone: cl.telephone || '', ide: '', delaiPaiement: null, notes: '',
    }
    if (cl.adresse && !cl.rue) Object.assign(contact, separerRue(cl.adresse))
    if (cl.localite && !cl.lieu) Object.assign(contact, separerLocalite(cl.localite))
    if (!cl.prenom && !cl.civilite) { contact.societe = cl.nom || ''; contact.nom = '' }
    e.contacts.push(contact)
  })
  e.parametres.numerotation.contact.compteurs.tous = e.contacts.length + 1

  // Documents : devisListe + factureListe, dédoublonnés par numéro
  const vus = new Set()
  const tous = [...(d.devisListe || []), ...(d.factureListe || []).map((f) => ({ ...f, typeDocument: 'facture' }))]
  for (const ancien of tous) {
    const type = ancien.typeDocument === 'facture' || ancien.numero?.startsWith('FAC-') ? 'facture' : 'devis'
    if (!ancien.numero || vus.has(ancien.numero)) continue
    vus.add(ancien.numero)
    let contactId = idsContacts.get(ancien.client?.id) ?? null
    if (!contactId && ancien.client?.nom) {
      const id = uid()
      e.contacts.push({
        id, numero: String(e.contacts.length + 1).padStart(4, '0'), type: 'client', societe: ancien.client.nom,
        civilite: '', prenom: '', nom: '', ...separerRue(ancien.client.adresse), ...separerLocalite(ancien.client.localite),
        pays: 'CH', email: ancien.client.email || '', telephone: ancien.client.telephone || '', ide: '', delaiPaiement: null, notes: '',
      })
      contactId = id
    }
    const statutAncien = (ancien.statut || '').toLowerCase()
    const doc = {
      id: uid(), type, numero: ancien.numero,
      statut: type === 'facture' ? (statutAncien === 'brouillon' ? 'brouillon' : 'emis') : (statutAncien.startsWith('valid') ? 'envoye' : 'brouillon'),
      date: ancien.date || today(),
      echeance: addDays(ancien.date || today(), ancien.delaiPaiement || 30),
      contactId, titre: ancien.titreProjet || '',
      prixTTC: c.tvaMode !== 'sus',
      lignes: (ancien.articles || []).map((a) => ({
        id: uid(), type: 'article', libelle: a.description || '', quantite: a.quantite ?? 1, unite: '',
        prix: a.prixUnitaire ?? 0, remise: 0, codeTva: e.parametres.tva.assujetti ? 'UN81' : '', compte: '3200',
      })),
      remise: ancien.remise?.active ? { mode: ancien.remise.mode === 'fixe' ? 'montant' : 'pourcent', valeur: ancien.remise.valeur || 0 } : { mode: 'pourcent', valeur: 0 },
      arrondi: !!ancien.arrondi,
      introduction: '', conclusion: '',
      reference: '', paiements: [], origineId: null, factureId: null, avoirPour: null,
      creeLe: new Date().toISOString(),
    }
    if (ancien.acompte?.montant > 0) {
      doc.paiements.push({ id: uid(), date: ancien.acompte.date || doc.date, montant: Number(ancien.acompte.montant), compte: '1020', libelle: 'Acompte (repris)' })
    }
    e.documents.push(doc)
  }

  // Compteurs repris des numéros existants (ex. FAC-2026-0006 → prochain 7 pour 2026)
  for (const d of e.documents) {
    const m = d.numero?.match(/(\d{4}).*?(\d+)$/)
    if (!m) continue
    const cpt = e.parametres.numerotation[d.type].compteurs
    cpt[m[1]] = Math.max(cpt[m[1]] || 1, Number(m[2]) + 1)
  }
  return e
}

// Lit un fichier de l'application ; null s'il n'existe pas, exception pour toute autre erreur
async function lireFichier(nom) {
  try {
    return await readTextFile(nom, base)
  } catch (err) {
    if (/os error 2|not found|no such file|introuvable/i.test(String(err))) return null
    throw err
  }
}

// Tant que la lecture a échoué, on n'écrit jamais : on ne doit pas écraser des données existantes
let lectureOk = false

export async function charger() {
  try {
    const contenu = await lireFichier(FICHIER)
    if (contenu) {
      Object.assign(state, fusionnerDefauts(JSON.parse(contenu), etatParDefaut()))
      // Reprise de la configuration WooCommerce de l'ancienne version si elle manque
      if (!state.woocommerce.url) {
        const ancien = await lireFichier(ANCIEN_FICHIER).catch(() => null)
        const woo = ancien ? JSON.parse(ancien).woocommerce : null
        if (woo?.url) Object.assign(state.woocommerce, woo, { actif: true })
      }
    } else {
      const ancien = await lireFichier(ANCIEN_FICHIER)
      if (ancien) {
        Object.assign(state, migrerAncien(JSON.parse(ancien)))
        ui.migration = `Données reprises de l'ancienne version : ${state.contacts.length} contacts, ${state.documents.length} documents. L'ancien fichier est conservé intact.`
      }
    }
    lectureOk = true
  } catch (err) {
    console.error('Chargement impossible :', err)
    ui.erreurSauvegarde = 'Lecture des données impossible — sauvegarde désactivée pour protéger les données : ' + err
  }
  if (lectureOk) await sauvegardeRotative()
  ui.pret = true
  if (lectureOk && ui.migration) sauvegarder()
}

let saveTimer
watch(state, () => {
  if (!ui.pret || !lectureOk) return
  clearTimeout(saveTimer)
  saveTimer = setTimeout(sauvegarder, 400)
}, { deep: true })

export async function sauvegarder() {
  try {
    await writeTextFile(FICHIER, JSON.stringify(state), base)
    ui.sauvegarde = new Date().toLocaleTimeString('fr-CH')
    ui.erreurSauvegarde = ''
  } catch (err) {
    console.error(err)
    ui.erreurSauvegarde = 'Sauvegarde impossible : ' + err
  }
}

// Copie de sécurité : une par jour de la semaine + une par mois (rotation bornée)
async function sauvegardeRotative() {
  try {
    const contenu = await lireFichier(FICHIER)
    if (!contenu) return
    await mkdir('sauvegardes', { ...base, recursive: true })
    const d = new Date()
    await writeTextFile(`sauvegardes/jour_${d.getDay()}.json`, contenu, base)
    await writeTextFile(`sauvegardes/mois_${today().slice(0, 7)}.json`, contenu, base)
  } catch (err) {
    console.warn('Sauvegarde rotative :', err)
  }
}

export function restaurer(data) {
  lectureOk = true
  const neuf = data.version === 2 ? fusionnerDefauts(data, etatParDefaut()) : migrerAncien(data)
  for (const k of Object.keys(state)) delete state[k]
  Object.assign(state, neuf)
}

export const reinitialiserPlanComptable = () => { state.comptes = JSON.parse(JSON.stringify(PLAN_COMPTABLE)) }
export const reinitialiserCodesTva = () => { state.codesTva = JSON.parse(JSON.stringify(CODES_TVA)) }
export const reinitialiserNumerotation = () => { state.parametres.numerotation = JSON.parse(JSON.stringify(NUMEROTATION)) }

// ── Accès indexés ───────────────────────────────────────
export const codesTva = computed(() => new Map(state.codesTva.map((c) => [c.id, c])))
export const comptesIdx = computed(() => new Map(state.comptes.map((c) => [c.numero, c])))
export const contactsIdx = computed(() => new Map(state.contacts.map((c) => [c.id, c])))
export const documentsIdx = computed(() => new Map(state.documents.map((d) => [d.id, d])))
export const achatsIdx = computed(() => new Map(state.achats.map((a) => [a.id, a])))

export const nomCompte = (n) => (n ? `${n} ${comptesIdx.value.get(n)?.nom ?? '(inconnu)'}` : '')
export const contactDe = (doc) => contactsIdx.value.get(doc?.contactId) || null
export const banqueParDefaut = () => state.comptesBancaires[0] || null
export const banqueParCompte = (compte) => state.comptesBancaires.find((b) => b.compte === compte)

const ctxCalcul = () => ({
  codesTva: codesTva.value,
  assujetti: state.parametres.tva.assujetti,
  compteVentes: state.parametres.comptes.ventes,
})

// ── Paiements (manuels + rapprochements bancaires) ──────
export const paiementsIdx = computed(() => {
  const idx = new Map()
  const ajouter = (id, p) => { if (!idx.has(id)) idx.set(id, []); idx.get(id).push(p) }
  for (const d of [...state.documents, ...state.achats]) for (const p of d.paiements || []) ajouter(d.id, { ...p, source: 'manuel' })
  for (const tx of state.transactions) {
    if (tx.statut !== 'rapprochee') continue
    const banque = state.comptesBancaires.find((b) => b.id === tx.compteBancaireId)
    for (const a of tx.allocations || []) {
      if (a.type === 'document' || a.type === 'achat') {
        ajouter(a.id, {
          id: tx.id + a.id, date: tx.date, montant: Math.abs(a.montant), ecart: a.ecart?.montant || 0,
          compte: banque?.compte || '1020', libelle: tx.contrepartie || tx.libelle, source: 'banque', transactionId: tx.id,
        })
      }
    }
  }
  return idx
})

// ── Calculs dérivés par document ────────────────────────
export const calculs = computed(() => {
  const res = new Map()
  const ctx = ctxCalcul()
  const auj = today()
  for (const d of state.documents) {
    const c = calculerVente(d, ctx)
    const paiements = paiementsIdx.value.get(d.id) || []
    const paye = r2(paiements.reduce((s, p) => s + p.montant + (p.ecart || 0), 0))
    const solde = r2(c.total - paye)
    res.set(d.id, { ...c, paiements, paye, solde, statutAffiche: statutAffiche(d, solde, auj) })
  }
  const ctxA = { codesTva: codesTva.value, assujetti: state.parametres.tva.assujetti }
  for (const a of state.achats) {
    const c = calculerAchat(a, ctxA)
    const paiements = paiementsIdx.value.get(a.id) || []
    const paye = r2(paiements.reduce((s, p) => s + p.montant + (p.ecart || 0), 0))
    const solde = r2(c.total - paye)
    let statutAff = a.statut === 'brouillon' ? 'Brouillon' : a.statut === 'annule' ? 'Annulé' : solde <= 0.004 ? 'Payé' : paye > 0 ? 'Partiel' : a.echeance && a.echeance < auj ? 'En retard' : 'Ouvert'
    res.set(a.id, { ...c, paiements, paye, solde, statutAffiche: statutAff })
  }
  return res
})

function statutAffiche(d, solde, auj) {
  if (d.statut === 'brouillon') return 'Brouillon'
  if (d.statut === 'annule') return 'Annulé'
  if (d.type === 'devis') {
    if (d.factureId) return 'Facturé'
    return { envoye: 'Envoyé', accepte: 'Accepté', refuse: 'Refusé' }[d.statut] || 'Envoyé'
  }
  if (d.type === 'avoir') return solde <= 0.004 ? 'Soldé' : 'Ouvert'
  if (solde <= 0.004) return 'Payé'
  if (d.echeance && d.echeance < auj) return 'En retard'
  const c = paiementsIdx.value.get(d.id)
  return c?.length ? 'Partiel' : 'Ouvert'
}

export const estOuvert = (doc) => {
  const c = calculs.value.get(doc.id)
  return doc.statut === 'emis' && c && Math.abs(c.solde) > 0.004
}

// ── Documents de vente ──────────────────────────────────
const textesDefaut = (type) => {
  const t = state.parametres.documents.textes
  if (type === 'devis') return { introduction: t.devisIntro, conclusion: t.devisPied }
  if (type === 'facture') return { introduction: t.factureIntro, conclusion: t.facturePied }
  return { introduction: '', conclusion: t.avoirPied }
}

export function nouvelleLigne(extra = {}) {
  return {
    id: uid(), type: 'article', libelle: '', quantite: 1, unite: '', prix: 0, remise: 0,
    codeTva: state.parametres.tva.assujetti ? state.parametres.tva.codeVenteDefaut : '',
    compte: state.parametres.comptes.ventes,
    ...extra,
  }
}

export function creerDocument(type, base = {}) {
  const date = today()
  const contact = contactsIdx.value.get(base.contactId)
  const delai = contact?.delaiPaiement ?? (type === 'devis' ? state.parametres.documents.validiteDevis : state.parametres.documents.delaiPaiement)
  const doc = {
    id: uid(), type, numero: null, statut: 'brouillon',
    date, echeance: addDays(date, delai),
    contactId: null, titre: '',
    prixTTC: state.parametres.tva.prixTTC,
    lignes: [nouvelleLigne()],
    remise: { mode: 'pourcent', valeur: 0 },
    arrondi: state.parametres.documents.arrondi05,
    ...textesDefaut(type),
    reference: '', paiements: [], origineId: null, factureId: null, avoirPour: null,
    creeLe: new Date().toISOString(),
    ...JSON.parse(JSON.stringify(base)),
  }
  state.documents.unshift(doc)
  return doc
}

const numerosExistants = (liste) => new Set(liste.map((d) => d.numero).filter(Boolean))

export function emettreDocument(doc) {
  if (!doc.numero) {
    doc.numero = attribuerNumero(state.parametres.numerotation[doc.type], doc.date, numerosExistants(state.documents))
  }
  if (doc.type === 'facture' && !doc.reference) {
    const ref = choisirReference(banqueParDefaut(), state.parametres.documents.referenceType, doc.numero)
    doc.reference = ref.reference
    doc.typeReference = ref.type
  }
  doc.statut = doc.type === 'devis' ? 'envoye' : 'emis'
  doc.emisLe = new Date().toISOString()
}

export function convertirEnFacture(devis) {
  const facture = creerDocument('facture', {
    contactId: devis.contactId, titre: devis.titre, prixTTC: devis.prixTTC,
    lignes: devis.lignes.map((l) => ({ ...l, id: uid() })),
    remise: devis.remise, arrondi: devis.arrondi, origineId: devis.id,
  })
  devis.factureId = facture.id
  if (devis.statut === 'brouillon' || devis.statut === 'envoye') devis.statut = 'accepte'
  return facture
}

export function creerAvoir(facture) {
  return creerDocument('avoir', {
    contactId: facture.contactId, titre: `Avoir sur facture ${facture.numero}`, prixTTC: facture.prixTTC,
    lignes: facture.lignes.map((l) => ({ ...l, id: uid() })),
    remise: facture.remise, arrondi: facture.arrondi, avoirPour: facture.id,
  })
}

export function dupliquerDocument(doc) {
  const { id: _i, numero: _n, statut: _s, reference: _r, paiements: _p, factureId: _f, emisLe: _e, envois: _v, ...reste } = JSON.parse(JSON.stringify(doc))
  return creerDocument(doc.type, { ...reste, lignes: reste.lignes.map((l) => ({ ...l, id: uid() })), origineId: null })
}

// Suppression définitive de pièces (ventes ou achats) avec nettoyage de tous les liens
function supprimerPieces(ids) {
  const set = new Set(ids)
  // Rapprochements bancaires pointant vers ces pièces : le mouvement redevient « à rapprocher »
  for (const tx of state.transactions) {
    if ((tx.allocations || []).some((a) => set.has(a.id))) { tx.allocations = []; tx.statut = 'ouverte' }
  }
  for (const d of [...state.documents, ...state.achats]) {
    if (set.has(d.id)) continue
    // Imputations d'avoir croisées
    d.paiements = (d.paiements || []).filter((p) => !set.has(p.avoirId) && !set.has(p.factureId))
    if (set.has(d.factureId)) { d.factureId = null; if (d.statut === 'accepte') d.statut = 'envoye' }
    if (set.has(d.origineId)) d.origineId = null
    if (set.has(d.avoirPour)) d.avoirPour = null
  }
  state.documents = state.documents.filter((d) => !set.has(d.id))
  state.achats = state.achats.filter((a) => !set.has(a.id))
}

export const supprimerDocument = (doc) => supprimerPieces([doc.id])
export const supprimerDocuments = (ids) => supprimerPieces(ids)
export const supprimerAchat = (achat) => supprimerPieces([achat.id])

// Imputation d'un avoir sur une facture : paiement sans mouvement de trésorerie
export function imputerAvoir(avoir, facture, montant) {
  const m = r2(montant)
  facture.paiements.push({ id: uid(), date: today(), montant: m, compte: null, libelle: `Avoir ${avoir.numero}`, avoirId: avoir.id })
  avoir.paiements.push({ id: uid(), date: today(), montant: m, compte: null, libelle: `Imputé sur ${facture.numero}`, factureId: facture.id })
}

// ── Achats ──────────────────────────────────────────────
export function creerAchat(base = {}) {
  const date = today()
  const fournisseur = contactsIdx.value.get(base.contactId)
  const a = {
    id: uid(), numero: null, statut: 'brouillon',
    contactId: null, numeroFournisseur: '', date, echeance: addDays(date, fournisseur?.delaiPaiement ?? 30),
    reference: '', iban: '', titre: '',
    lignes: [{
      id: uid(), libelle: '', montant: 0,
      compte: fournisseur?.compteCharge || state.parametres.comptes.achats,
      codeTva: state.parametres.tva.assujetti ? state.parametres.tva.codeAchatDefaut : '',
    }],
    piece: '', paiements: [], creeLe: new Date().toISOString(),
    ...base,
  }
  state.achats.unshift(a)
  return a
}

export function enregistrerAchat(a) {
  if (!a.numero) a.numero = attribuerNumero(state.parametres.numerotation.achat, a.date, numerosExistants(state.achats))
  a.statut = 'enregistre'
}

// ── Contacts ────────────────────────────────────────────
export function creerContact(base = {}) {
  const c = {
    id: uid(),
    numero: attribuerNumero(state.parametres.numerotation.contact, today(), new Set(state.contacts.map((x) => x.numero))),
    type: 'client', societe: '', civilite: '', prenom: '', nom: '',
    rue: '', numeroRue: '', npa: '', localite: '', pays: 'CH',
    email: '', telephone: '', ide: '', delaiPaiement: null, compteCharge: '', iban: '', notes: '',
    ...base,
  }
  state.contacts.push(c)
  return c
}

export const contactUtilise = (id) =>
  state.documents.some((d) => d.contactId === id) || state.achats.some((a) => a.contactId === id)

// ── Écritures manuelles ─────────────────────────────────
export function creerEcriture(base = {}) {
  const date = base.date || today()
  const e = {
    id: uid(),
    numero: attribuerNumero(state.parametres.numerotation.ecriture, date, new Set(state.ecritures.map((x) => x.numero))),
    date, libelle: '', debit: '', credit: '', montant: 0, codeTva: '',
    ...base,
  }
  state.ecritures.push(e)
  return e
}

// ── Banque : import & rapprochement ─────────────────────
export function importerTransactions(compteBancaireId, transactions, fichier) {
  const duCompte = state.transactions.filter((t) => t.compteBancaireId === compteBancaireId)
  const existantes = new Set(duCompte.map(cleTransaction))
  // Même mouvement venu d'une autre source (relevé PDF lu par l'IA vs camt) : reconnu par date + montant.
  // On compte les occurrences pour ne pas écarter deux achats identiques le même jour.
  const sourceImport = transactions[0]?.source || 'banque'
  const autresSources = new Map()
  for (const t of duCompte) {
    if ((t.source || 'banque') === sourceImport) continue
    const k = `${t.date}|${t.montant}`
    autresSources.set(k, (autresSources.get(k) || 0) + 1)
  }
  const importId = uid()
  let ajoutees = 0, doublons = 0
  for (const t of transactions) {
    const tx = { id: uid(), compteBancaireId, importId, statut: 'ouverte', allocations: [], ...t }
    const cle = cleTransaction(tx)
    if (existantes.has(cle)) { doublons++; continue }
    const k2 = `${tx.date}|${tx.montant}`
    if (autresSources.get(k2) > 0) { autresSources.set(k2, autresSources.get(k2) - 1); doublons++; continue }
    existantes.add(cle)
    state.transactions.push(tx)
    ajoutees++
  }
  state.imports.push({ id: importId, compteBancaireId, fichier, date: new Date().toISOString(), ajoutees, doublons })
  return { ajoutees, doublons }
}

const cleTransaction = (t) => t.refBanque
  ? `R|${t.refBanque}|${t.montant}`
  : `H|${t.date}|${t.montant}|${normaliserReference(t.reference)}|${(t.libelle || '').slice(0, 60)}`

export function rapprocher(tx, allocations) {
  tx.allocations = allocations.map((a) => ({ ...a, montant: r2(a.montant) }))
  tx.statut = 'rapprochee'
}

export function annulerRapprochement(tx) {
  tx.allocations = []
  tx.statut = 'ouverte'
}

export function ignorerTransaction(tx) {
  tx.allocations = []
  tx.statut = tx.statut === 'ignoree' ? 'ouverte' : 'ignoree'
}

// Suggestions de rapprochement pour une transaction
export function suggestions(tx) {
  const res = []
  const texte = `${tx.libelle} ${tx.contrepartie} ${tx.reference}`.toUpperCase().replace(/\s+/g, ' ')
  const textesSansEspace = texte.replace(/\s/g, '')
  const ref = normaliserReference(tx.reference)
  const montant = Math.abs(tx.montant)

  const proche = (d, jours) => d && tx.date && Math.abs(new Date(tx.date) - new Date(d)) <= jours * 864e5
  const evaluer = (doc, type, numero, refDoc, nom, dateDoc) => {
    const c = calculs.value.get(doc.id)
    if (!c) return
    const solde = Math.abs(c.solde)
    let score = 0
    const raisons = []
    if (ref && refDoc && normaliserReference(refDoc) === ref) { score += 100; raisons.push('référence identique') }
    if (numero && textesSansEspace.includes(String(numero).toUpperCase().replace(/\s/g, ''))) { score += 50; raisons.push('numéro trouvé') }
    if (Math.abs(solde - montant) < 0.005) { score += 40; raisons.push('montant exact') }
    const nomNorm = (nom || '').toUpperCase()
    // Nom complet, ou premier mot significatif (« MIGROS M-MARKET 2000 » pour le contact « Migros Neuchâtel »)
    const premierMot = nomNorm.split(/[\s,.-]+/).find((m) => m.length > 3 && !['SARL', 'SÀRL', 'GMBH', 'SOCIETE'].includes(m))
    if ((nomNorm.length > 2 && texte.includes(nomNorm)) || (premierMot && texte.includes(premierMot))) { score += 20; raisons.push('nom du contact') }
    if (proche(dateDoc, 7)) { score += 15; raisons.push('date proche') }
    if (score >= 40) res.push({ type, id: doc.id, score, raisons, solde, numero, nom })
  }

  if (tx.montant > 0) {
    for (const d of state.documents) {
      if (d.type !== 'facture' || !estOuvert(d)) continue
      evaluer(d, 'document', d.numero, d.reference, nomContact(contactDe(d)), d.echeance)
    }
  } else {
    for (const a of state.achats) {
      if (a.statut !== 'enregistre' || Math.abs(calculs.value.get(a.id)?.solde || 0) < 0.005) continue
      evaluer(a, 'achat', a.numeroFournisseur, a.reference, nomContact(contactDe(a)), a.date)
    }
    for (const d of state.documents) {
      if (d.type !== 'avoir' || !estOuvert(d)) continue
      evaluer(d, 'document', d.numero, '', nomContact(contactDe(d)))
    }
  }
  res.sort((a, b) => b.score - a.score)

  // Règles d'affectation
  const regles = state.regles
    .filter((r) => r.texte && texte.includes(r.texte.toUpperCase()) && (r.sens === 'tous' || (r.sens === 'credit') === tx.montant > 0))
    .map((r) => ({ type: 'compte', compte: r.compte, codeTva: r.codeTva || '', libelle: r.libelle || '', score: 60, raisons: [`règle « ${r.texte} »`], regleId: r.id }))

  return [...res, ...regles]
}

// Rapprochement automatique des correspondances sûres
export function rapprochementAutomatique(compteBancaireId) {
  let n = 0
  for (const tx of state.transactions) {
    if (tx.statut !== 'ouverte' || (compteBancaireId && tx.compteBancaireId !== compteBancaireId)) continue
    const s = suggestions(tx)
    const top = s[0]
    if (!top) continue
    const sur = top.type === 'compte'
      ? true
      : top.raisons.includes('montant exact') && (
        top.raisons.includes('référence identique') || top.raisons.includes('numéro trouvé')
        // Paiement par carte d'un ticket : même montant, même fournisseur, quelques jours d'écart
        || (top.raisons.includes('nom du contact') && top.raisons.includes('date proche')))
    // On exige qu'il n'y ait pas deux candidats ex æquo
    if (!sur || (s[1] && s[1].type !== 'compte' && s[1].score === top.score)) continue
    if (top.type === 'compte') rapprocher(tx, [{ type: 'compte', compte: top.compte, codeTva: top.codeTva, libelle: top.libelle, montant: tx.montant }])
    else rapprocher(tx, [{ type: top.type, id: top.id, montant: tx.montant }])
    n++
  }
  return n
}
