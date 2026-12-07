// Pont Kywe — côté interface. Le serveur local (src-tauri/src/kywe.rs) transmet ici les
// demandes de l'app Kywe ; on les exécute avec les actions de store.js.
//
// Règle : Kywe prépare, l'utilisateur valide. Tout ce que Kywe crée est un BROUILLON
// (pas de numéro, pas d'écriture comptable) ; l'émission se fait dans Fish.
import { listen } from '@tauri-apps/api/event'
import { invoke } from '@tauri-apps/api/core'
import {
  state, ui, calculs, contactsIdx, documentsIdx, estOuvert, contactDe, toast, naviguer,
  creerDocument, convertirEnFacture, creerAchat, creerContact, nouvelleLigne,
} from '../store.js'
import { comptesPourKywe } from './exercices.js'
import { modeConfidentiel } from './ia.js'
import { r2, today, addDays, uid, nomContact } from './format.js'

const TYPES_DOC = ['devis', 'facture']
const MAX_LIGNES = 60

const txt = (v, max = 500) => String(v ?? '').trim().slice(0, max)
const nombre = (v, defaut = 0) => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(/['\s]/g, '').replace(',', '.'))
  return Number.isFinite(n) ? n : defaut
}
const dateIso = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '')
const plier = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()

class ErreurOutil extends Error {}
const echec = (m) => { throw new ErreurOutil(m) }

// ── Contacts ──────────────────────────────────────────────
const resumeContact = (c) => ({
  id: c.id, numero: c.numero, nom: nomContact(c), type: c.type,
  personne: [c.prenom, c.nom].filter(Boolean).join(' ') || undefined,
  localite: [c.npa, c.localite].filter(Boolean).join(' ') || undefined,
  email: c.email || undefined,
})

function chercherContacts(texte, limite = 10) {
  const q = plier(texte)
  if (!q) return state.contacts.slice(0, limite)
  const mots = q.split(/\s+/)
  return state.contacts
    .map((c) => {
      const foin = plier([c.societe, c.prenom, c.nom, c.localite, c.email, c.numero].join(' '))
      const nom = plier(nomContact(c))
      const score = nom === q ? 3 : nom.startsWith(q) ? 2 : mots.every((m) => foin.includes(m)) ? 1 : 0
      return { c, score }
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limite)
    .map((x) => x.c)
}

// Contact désigné par id, ou par nom (un seul résultat clair), ou créé s'il n'existe pas.
function resoudreContact(args, typeContact) {
  if (args.contact_id) {
    const c = contactsIdx.value.get(String(args.contact_id))
    if (!c) echec(`Contact ${args.contact_id} introuvable.`)
    return { contact: c, cree: false }
  }
  const nom = txt(args.client ?? args.fournisseur ?? args.contact, 200)
  if (!nom) return { contact: null, cree: false }
  const trouves = chercherContacts(nom, 5)
  const exact = trouves.filter((c) => plier(nomContact(c)) === plier(nom))
  if (exact.length === 1) return { contact: exact[0], cree: false }
  if (exact.length > 1 || trouves.length > 1) {
    echec(`Plusieurs contacts correspondent à « ${nom} » : ` +
      trouves.map((c) => `${nomContact(c)} (id ${c.id}${c.localite ? ', ' + c.localite : ''})`).join(' ; ') +
      '. Rappelle l\'outil avec contact_id.')
  }
  if (trouves.length === 1) return { contact: trouves[0], cree: false }
  // Inconnu : nouveau contact (société si le nom ressemble à une entreprise, sinon personne).
  const a = args.adresse || {}
  const estSociete = /\b(sa|sàrl|sarl|gmbh|ag|sa\.|ltd|inc|sas|association|fondation|commune)\b/i.test(nom) || !/\s/.test(nom)
  const [prenom, ...reste] = nom.split(/\s+/)
  const contact = creerContact({
    type: typeContact,
    ...(estSociete ? { societe: nom } : { prenom, nom: reste.join(' ') }),
    rue: txt(a.rue, 120), numeroRue: txt(a.numero, 20), npa: txt(a.npa, 10), localite: txt(a.localite, 80),
    email: txt(args.email, 200), telephone: txt(args.telephone, 40),
  })
  return { contact, cree: true }
}

// ── Documents ─────────────────────────────────────────────
function codeTvaVente(code) {
  if (!state.parametres.tva.assujetti) return ''
  const c = txt(code, 10).toUpperCase()
  const ok = state.codesTva.find((x) => x.id === c && x.type === 'vente' && x.actif !== false)
  return ok ? ok.id : state.parametres.tva.codeVenteDefaut
}
function codeTvaAchat(code) {
  if (!state.parametres.tva.assujetti) return ''
  const c = txt(code, 10).toUpperCase()
  const ok = state.codesTva.find((x) => x.id === c && x.type !== 'vente' && x.actif !== false)
  return ok ? ok.id : state.parametres.tva.codeAchatDefaut
}
const compteExiste = (n) => state.comptes.some((c) => c.numero === String(n))

function lignesVente(lignes) {
  if (!Array.isArray(lignes) || !lignes.length) echec('Aucune ligne : indique au moins une prestation ou un article.')
  return lignes.slice(0, MAX_LIGNES).map((l) => {
    if (l.type === 'texte') return nouvelleLigne({ type: 'texte', libelle: txt(l.libelle, 2000), quantite: 0, prix: 0 })
    const article = l.article ? state.articles.find((a) => plier(a.code) === plier(l.article) || plier(a.libelle) === plier(l.article)) : null
    const ligne = nouvelleLigne({
      libelle: txt(l.libelle || article?.libelle, 2000),
      quantite: nombre(l.quantite, 1),
      unite: txt(l.unite || article?.unite, 20),
      prix: r2(nombre(l.prix, article?.prix ?? 0)),
      remise: Math.min(100, Math.max(0, nombre(l.remise, 0))),
    })
    ligne.codeTva = codeTvaVente(l.code_tva || article?.codeTva)
    if (article?.compte && compteExiste(article.compte)) ligne.compte = article.compte
    if (l.compte && compteExiste(l.compte)) ligne.compte = String(l.compte)
    if (!ligne.libelle) echec('Une ligne n\'a pas de libellé.')
    return ligne
  })
}

const libelleType = { devis: 'Devis', facture: 'Facture', avoir: 'Avoir' }

function resumeDocument(d) {
  const c = calculs.value.get(d.id) || {}
  return {
    id: d.id, type: d.type, numero: d.numero || '(brouillon, sans numéro)', statut: c.statutAffiche,
    date: d.date, echeance: d.echeance, client: nomContact(contactDe(d)) || '(aucun client)', titre: d.titre || undefined,
    total: c.total, totalHT: c.totalHT, tva: c.totalTVA, solde: d.type === 'devis' ? undefined : c.solde,
    prixTTC: d.prixTTC, creeParKywe: d.creeParKywe || undefined,
  }
}

function trouverDocument(ref, types) {
  const r = txt(ref, 80)
  if (!r) echec('Document non précisé.')
  const d = documentsIdx.value.get(r) || state.documents.find((x) => x.numero && plier(x.numero) === plier(r))
  if (!d || (types && !types.includes(d.type))) echec(`Document « ${r} » introuvable.`)
  return d
}

function creerDocumentKywe(args) {
  const type = txt(args.type, 10).toLowerCase()
  if (!TYPES_DOC.includes(type)) echec('type doit être « devis » ou « facture ».')
  const lignes = lignesVente(args.lignes)
  const { contact, cree } = resoudreContact(args, 'client')
  const base = {
    contactId: contact?.id ?? null,
    titre: txt(args.titre, 200),
    lignes,
    creeParKywe: new Date().toISOString(),
  }
  if (typeof args.prix_ttc === 'boolean') base.prixTTC = args.prix_ttc
  const date = dateIso(args.date)
  if (date) base.date = date
  if (args.introduction) base.introduction = txt(args.introduction, 4000)
  if (args.conclusion) base.conclusion = txt(args.conclusion, 4000)
  if (nombre(args.remise_pourcent) > 0) base.remise = { mode: 'pourcent', valeur: Math.min(100, nombre(args.remise_pourcent)) }
  const doc = creerDocument(type, base)
  // Échéance recalculée si la date a été imposée (creerDocument part d'aujourd'hui).
  if (date) {
    const delai = contact?.delaiPaiement ?? (type === 'devis' ? state.parametres.documents.validiteDevis : state.parametres.documents.delaiPaiement)
    doc.echeance = addDays(date, delai)
  }
  toast(`Kywe a préparé ${type === 'devis' ? 'un devis' : 'une facture'} en brouillon${contact ? ' pour ' + nomContact(contact) : ''}.`)
  return {
    ...resumeDocument(doc),
    contactCree: cree ? resumeContact(contact) : undefined,
    message: `${libelleType[type]} créé${type === 'facture' ? 'e' : ''} en brouillon dans Fish. L'utilisateur le vérifie et l'émet lui-même dans Fish.`,
  }
}

function convertirKywe(args) {
  const devis = trouverDocument(args.devis, ['devis'])
  if (devis.factureId) {
    const f = documentsIdx.value.get(devis.factureId)
    if (f) return { ...resumeDocument(f), message: 'Ce devis a déjà été transformé en facture.' }
  }
  const facture = convertirEnFacture(devis)
  facture.creeParKywe = new Date().toISOString()
  toast(`Kywe a transformé le devis ${devis.numero || ''} en facture brouillon.`)
  return { ...resumeDocument(facture), message: 'Facture créée en brouillon à partir du devis.' }
}

function listerDocuments(args) {
  const type = txt(args.type, 10).toLowerCase()
  const filtre = txt(args.filtre, 20).toLowerCase() // ouverts | brouillons | en_retard | tous
  const q = plier(args.client)
  const auj = today()
  let liste = state.documents.filter((d) => (!type || d.type === type))
  if (filtre === 'ouverts') liste = liste.filter((d) => estOuvert(d))
  else if (filtre === 'brouillons') liste = liste.filter((d) => d.statut === 'brouillon')
  else if (filtre === 'en_retard') liste = liste.filter((d) => estOuvert(d) && d.echeance && d.echeance < auj)
  if (q) liste = liste.filter((d) => plier(nomContact(contactDe(d))).includes(q))
  const limite = Math.min(50, Math.max(1, nombre(args.limite, 20)))
  const res = liste.slice(0, limite).map(resumeDocument)
  const ouverts = liste.filter((d) => d.type === 'facture' && estOuvert(d))
  return {
    nombre: liste.length,
    affiches: res.length,
    totalOuvert: ouverts.length ? r2(ouverts.reduce((s, d) => s + (calculs.value.get(d.id)?.solde || 0), 0)) : undefined,
    documents: res,
  }
}

function lireDocument(args) {
  const d = trouverDocument(args.document)
  const c = calculs.value.get(d.id) || {}
  return {
    ...resumeDocument(d),
    introduction: d.introduction || undefined,
    conclusion: d.conclusion || undefined,
    lignes: d.lignes.map((l) => (l.type === 'texte'
      ? { type: 'texte', libelle: l.libelle }
      : { libelle: l.libelle, quantite: l.quantite, unite: l.unite || undefined, prix: l.prix, remise: l.remise || undefined, code_tva: l.codeTva || undefined })),
    paiements: (c.paiements || []).map((p) => ({ date: p.date, montant: p.montant, libelle: p.libelle })),
  }
}

// ── Achats ────────────────────────────────────────────────
function creerAchatKywe(args) {
  if (!Array.isArray(args.lignes) || !args.lignes.length) echec('Aucune ligne : indique au moins un montant.')
  const { contact, cree } = resoudreContact(args, 'fournisseur')
  const compteDefaut = contact?.compteCharge || state.parametres.comptes.achats
  const lignes = args.lignes.slice(0, MAX_LIGNES).map((l) => ({
    id: uid(),
    libelle: txt(l.libelle, 500),
    montant: r2(nombre(l.montant_ttc ?? l.montant)),
    compte: l.compte && compteExiste(l.compte) ? String(l.compte) : compteDefaut,
    codeTva: codeTvaAchat(l.code_tva),
  }))
  const base = {
    contactId: contact?.id ?? null,
    numeroFournisseur: txt(args.numero_fournisseur, 60),
    titre: txt(args.titre, 200),
    reference: txt(args.reference, 40).replace(/\s/g, ''),
    iban: txt(args.iban, 40).replace(/\s/g, ''),
    lignes,
    creeParKywe: new Date().toISOString(),
  }
  const date = dateIso(args.date)
  if (date) base.date = date
  const echeance = dateIso(args.echeance)
  if (echeance) base.echeance = echeance
  else if (date) base.echeance = addDays(date, contact?.delaiPaiement ?? 30)
  const a = creerAchat(base)
  const c = calculs.value.get(a.id) || {}
  toast(`Kywe a préparé une facture fournisseur en brouillon${contact ? ' (' + nomContact(contact) + ')' : ''}.`)
  return {
    id: a.id, type: 'achat', statut: 'Brouillon', fournisseur: nomContact(contact) || '(aucun fournisseur)',
    date: a.date, echeance: a.echeance, total: c.total, tva: c.totalTVA,
    contactCree: cree ? resumeContact(contact) : undefined,
    message: 'Facture fournisseur créée en brouillon dans Fish (Achats). L\'utilisateur la vérifie et l\'enregistre lui-même.',
  }
}

// ── Contexte ──────────────────────────────────────────────
function etat() {
  const t = state.parametres.tva
  const ouvertes = state.documents.filter((d) => d.type === 'facture' && estOuvert(d))
  return {
    app: 'Fish',
    entreprise: state.entreprise.nom || undefined,
    devise: state.parametres.devise || 'CHF',
    tva: {
      assujetti: t.assujetti,
      prixTTCParDefaut: t.prixTTC,
      codesVente: t.assujetti ? state.codesTva.filter((c) => c.type === 'vente' && c.actif !== false).map((c) => ({ code: c.id, libelle: c.libelle, taux: c.taux })) : [],
      codesAchat: t.assujetti ? state.codesTva.filter((c) => c.type !== 'vente' && c.actif !== false).map((c) => ({ code: c.id, libelle: c.libelle, taux: c.taux })) : [],
    },
    articles: state.articles.slice(0, 80).map((a) => ({ code: a.code || undefined, libelle: a.libelle, unite: a.unite || undefined, prix: a.prix })),
    contacts: state.contacts.length,
    facturesOuvertes: { nombre: ouvertes.length, total: r2(ouvertes.reduce((s, d) => s + (calculs.value.get(d.id)?.solde || 0), 0)) },
    brouillons: state.documents.filter((d) => d.statut === 'brouillon').length,
  }
}

// Contacts et documents récents, résumés : donnés à Kywe en ligne pour qu'il sache à qui
// et à quoi l'utilisateur fait référence sans pouvoir interroger Fish en direct.
function apercu() {
  return {
    ...etat(),
    listeContacts: state.contacts.slice(0, 300).map((c) => ({ id: c.id, nom: nomContact(c), type: c.type, localite: c.localite || undefined })),
    documentsRecents: state.documents.slice(0, 30).map(resumeDocument),
    facturesOuvertesListe: state.documents.filter((d) => d.type === 'facture' && estOuvert(d)).slice(0, 50).map(resumeDocument),
  }
}

function ouvrir(args) {
  const id = txt(args.id, 80)
  if (documentsIdx.value.get(id)) naviguer('document', { id })
  else if (state.achats.some((a) => a.id === id)) naviguer('achats', { id })
  else echec('Pièce introuvable.')
  return { message: 'Ouvert dans Fish.' }
}

const OUTILS = {
  etat,
  apercu,
  chercher_contacts: (a) => ({ contacts: chercherContacts(a.texte, Math.min(30, nombre(a.limite, 10))).map(resumeContact) }),
  creer_document: creerDocumentKywe,
  devis_en_facture: convertirKywe,
  lister_documents: listerDocuments,
  lire_document: lireDocument,
  creer_achat: creerAchatKywe,
  comptes: (a) => comptesPourKywe(txt(a.recherche, 60)),
  ouvrir,
}
// Bilans et résultats : jamais pour Kywe en ligne, même hors mode confidentiel.
const LOCAL_SEULEMENT = new Set(['comptes'])

async function executer(outil, args, source = '') {
  if (!ui.pret) return { ok: false, erreur: 'Fish est en cours de démarrage, réessayez dans un instant.' }
  if (state.modules?.kywe === false) return { ok: false, erreur: 'La connexion à Kywe est désactivée dans Fish (Paramètres › Modules).' }
  if (ui.erreurSauvegarde) return { ok: false, erreur: 'Fish ne peut pas enregistrer ses données pour le moment : ' + ui.erreurSauvegarde }
  if (source !== 'local' && (modeConfidentiel() || !state.ia.kyweEnLigne || LOCAL_SEULEMENT.has(outil))) {
    return { ok: false, erreur: 'Accès réservé à l\'IA locale de Kywe (2.7 ou plus récent). Pour autoriser Kywe en ligne : Fish › IA › Réglages.' }
  }
  const fn = OUTILS[outil]
  if (!fn) return { ok: false, erreur: `Outil inconnu : ${outil}.` }
  try {
    return { ok: true, resultat: await fn(args && typeof args === 'object' ? args : {}) }
  } catch (e) {
    if (!(e instanceof ErreurOutil)) console.error('Pont Kywe :', e)
    return { ok: false, erreur: e.message || String(e) }
  }
}

let demarre = false
export async function demarrerPontKywe() {
  if (demarre || !window.__TAURI_INTERNALS__) return
  demarre = true
  await listen('kywe-appel', async ({ payload }) => {
    const res = await executer(payload.outil, payload.args, payload.source)
    await invoke('kywe_reponse', { id: payload.id, resultat: JSON.stringify(res) }).catch((e) => console.error('Pont Kywe :', e))
  })
}

export const _test = { executer, OUTILS }
