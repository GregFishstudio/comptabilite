// Import complet depuis Bexio via son API REST (jeton d'accès personnel).
// Les requêtes passent par la commande Rust générique `woo_request` (DNS public + proxy Windows).
import { invoke } from '@tauri-apps/api/core'
import { state, calculs, creerContact } from '../store.js'
import { attribuerNumero } from './numbering.js'
import { uid, r2, today } from './format.js'

const BASE = 'https://api.bexio.com'

async function get(token, chemin) {
  const res = await invoke('woo_request', {
    url: BASE + chemin,
    method: 'GET',
    headers: { Authorization: `Bearer ${token.trim()}`, Accept: 'application/json' },
    body: null,
  })
  if (res.status === 401) throw new Error('Jeton refusé (401) : vérifie le jeton d\'accès Bexio.')
  if (res.status === 403) throw new Error(`Accès refusé (403) à ${chemin} : le jeton n'a pas les droits nécessaires.`)
  if (res.status === 429) {
    await new Promise((r) => setTimeout(r, 1500))
    return get(token, chemin)
  }
  if (res.status < 200 || res.status >= 300) throw new Error(`Erreur ${res.status} sur ${chemin}`)
  return JSON.parse(res.body || 'null')
}

// Listes paginées par limit/offset (API 2.0 et 3.0)
async function tout(token, chemin, taille = 500) {
  const res = []
  for (let offset = 0; ; offset += taille) {
    const sep = chemin.includes('?') ? '&' : '?'
    const page = await get(token, `${chemin}${sep}limit=${taille}&offset=${offset}`)
    const lignes = Array.isArray(page) ? page : page?.data || []
    res.push(...lignes)
    if (lignes.length < taille) break
  }
  return res
}

// Listes paginées par page (API 4.0 achats)
async function toutParPage(token, chemin, taille = 100) {
  const res = []
  for (let page = 1; page < 500; page++) {
    const sep = chemin.includes('?') ? '&' : '?'
    const r = await get(token, `${chemin}${sep}limit=${taille}&page=${page}`)
    const lignes = Array.isArray(r) ? r : r?.data || []
    res.push(...lignes)
    const total = r?.paging?.page_count
    if (lignes.length < taille || (total && page >= total)) break
  }
  return res
}

const texteBrut = (html) => {
  if (!html) return ''
  const avecSauts = String(html).replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li)>/gi, '\n')
  const doc = new DOMParser().parseFromString(avecSauts, 'text/html')
  return (doc.body.textContent || '').replace(/\n{3,}/g, '\n\n').trim()
}
const date = (s) => (s ? String(s).slice(0, 10) : '')
const nombre = (v) => (v == null || v === '' ? 0 : Number(v) || 0)

/**
 * Récupère toutes les données de Bexio (sans rien modifier dans Fish).
 * @param choix { comptes, contacts, articles, devis, factures, achats, journal, journalDepuis }
 * @param progression (message) => void
 */
export async function recupererBexio(token, choix, progression = () => {}) {
  const d = { avertissements: [] }
  const essayer = async (nom, f) => {
    try { return await f() } catch (e) {
      if (/401/.test(e.message)) throw e
      d.avertissements.push(`${nom} : ${e.message}`)
      return []
    }
  }

  progression('Connexion et référentiels…')
  d.comptesBx = await tout(token, '/2.0/accounts')
  d.taxes = await essayer('Taux de TVA', () => tout(token, '/3.0/taxes'))
  d.pays = await essayer('Pays', () => tout(token, '/2.0/country'))
  d.unites = await essayer('Unités', () => tout(token, '/2.0/unit'))

  if (choix.contacts || choix.devis || choix.factures || choix.achats) {
    progression('Contacts…')
    d.contacts = await tout(token, '/2.0/contact')
  }
  if (choix.articles) {
    progression('Articles…')
    d.articles = await essayer('Articles', () => tout(token, '/2.0/article'))
  }
  // Devis et factures : la liste puis le détail de chacun (pour les positions)
  for (const [cle, chemin, nom] of [['devis', '/2.0/kb_offer', 'Devis'], ['factures', '/2.0/kb_invoice', 'Factures']]) {
    if (!choix[cle]) continue
    progression(`${nom} : liste…`)
    const liste = await essayer(nom, () => tout(token, chemin))
    d[cle] = []
    for (const [i, x] of liste.entries()) {
      progression(`${nom} : ${i + 1} / ${liste.length}`)
      d[cle].push(x.positions ? x : await essayer(`${nom} ${x.document_nr}`, () => get(token, `${chemin}/${x.id}`)) || x)
    }
  }
  if (choix.achats) {
    progression('Factures fournisseurs…')
    d.achats = await essayer('Factures fournisseurs', () => toutParPage(token, '/4.0/purchase/bills'))
  }
  if (choix.journal) {
    progression('Journal comptable…')
    const q = new URLSearchParams()
    if (choix.journalDepuis) q.set('from', choix.journalDepuis)
    q.set('to', today())
    d.journal = await essayer('Journal', () => tout(token, `/3.0/accounting/journal?${q}`, 1000))
  }
  progression('')
  return d
}

// Résumé avant import
export function resumerBexio(d, choix) {
  const n = (x) => (x ? x.length : 0)
  return [
    choix.comptes && ['Comptes', n(d.comptesBx)],
    choix.contacts && ['Contacts', n(d.contacts)],
    choix.articles && ['Articles', n(d.articles)],
    choix.devis && ['Devis', n(d.devis)],
    choix.factures && ['Factures', n(d.factures)],
    choix.achats && ['Factures fournisseurs', n(d.achats)],
    choix.journal && ['Écritures du journal', n(d.journal)],
  ].filter(Boolean)
}

const TYPE_COMPTE = { 1: 'produit', 2: 'charge', 3: 'actif', 4: 'passif', 5: 'passif' }
const typeParClasse = (n) => ({ 1: 'actif', 2: 'passif', 3: 'produit', 9: 'passif' }[String(n)[0]] || 'charge')

/** Écrit dans Fish. Tout porte le même importId : annulable en une fois. */
export function importerBexio(d, choix) {
  const importId = uid()
  const stats = {}
  const compter = (k) => { stats[k] = (stats[k] || 0) + 1 }

  // Correspondances Bexio → Fish
  const noCompte = new Map((d.comptesBx || []).map((c) => [c.id, String(c.account_no ?? c.account_nr ?? '')]))
  const codeTaxe = new Map((d.taxes || []).map((t) => [t.id, String(t.code || t.name || '').toUpperCase()]))
  const codeFish = (taxId) => {
    const c = codeTaxe.get(taxId)
    return c && state.codesTva.some((x) => x.id === c) ? c : ''
  }
  const paysIso = new Map((d.pays || []).map((p) => [p.id, (p.iso_3166_alpha2 || p.name_short || '').toUpperCase()]))
  const unite = new Map((d.unites || []).map((u) => [u.id, u.name]))

  // 1. Plan comptable
  if (choix.comptes) {
    for (const c of d.comptesBx || []) {
      const numero = String(c.account_no ?? '')
      if (!/^\d{3,6}$/.test(numero)) continue
      const existant = state.comptes.find((x) => x.numero === numero)
      if (existant) { existant.nom = c.name || existant.nom; continue }
      state.comptes.push({ numero, nom: c.name || `Compte ${numero}`, type: TYPE_COMPTE[c.account_type] || typeParClasse(numero), actif: c.is_active !== false, importId })
      compter('Comptes')
    }
  }
  // Comptes référencés mais absents du plan (ex. comptes non importés)
  const assurerCompte = (numero) => {
    if (!numero || state.comptes.some((x) => x.numero === numero)) return
    const bx = (d.comptesBx || []).find((c) => String(c.account_no) === numero)
    state.comptes.push({ numero, nom: bx?.name || `Compte ${numero}`, type: TYPE_COMPTE[bx?.account_type] || typeParClasse(numero), actif: true, importId })
  }

  // 2. Contacts (tous ceux nécessaires aux pièces, même si non cochés)
  const contactFish = new Map(state.contacts.filter((c) => c.bexioId).map((c) => [c.bexioId, c.id]))
  const utiles = new Set([...(d.devis || []), ...(d.factures || [])].map((x) => x.contact_id).concat((d.achats || []).map((x) => x.supplier_id ?? x.contact_id)))
  for (const c of d.contacts || []) {
    if (contactFish.has(c.id) || (!choix.contacts && !utiles.has(c.id))) continue
    const personne = c.contact_type_id === 2
    let rue = c.street_name ?? '', numeroRue = c.house_number ?? ''
    if (!rue && c.address) {
      const m = String(c.address).split('\n')[0].trim().match(/^(.*?)\s+(\d+[a-zA-Z]?)$/)
      ;[rue, numeroRue] = m ? [m[1], m[2]] : [String(c.address).split('\n')[0], '']
    }
    const nouveau = creerContact({
      bexioId: c.id, importId,
      type: 'client',
      societe: personne ? '' : [c.name_1, c.name_2].filter(Boolean).join(' '),
      nom: personne ? c.name_1 || '' : '', prenom: personne ? c.name_2 || '' : '',
      rue, numeroRue, npa: String(c.postcode ?? ''), localite: c.city || '',
      pays: paysIso.get(c.country_id) || 'CH',
      email: c.mail || '', telephone: c.phone_fixed || c.phone_mobile || '',
      notes: texteBrut(c.remarks),
      ...(c.nr ? { numero: String(c.nr) } : {}),
    })
    contactFish.set(c.id, nouveau.id)
    compter('Contacts')
  }
  const marquerType = (bexioId, type) => {
    const c = state.contacts.find((x) => x.id === contactFish.get(bexioId))
    if (c && c.type !== type && c.type !== 'les deux') c.type = c.type === 'client' && type === 'fournisseur' && state.documents.some((x) => x.contactId === c.id) ? 'les deux' : type
  }

  // 3. Articles
  for (const a of d.articles || []) {
    if (state.articles.some((x) => x.bexioId === a.id)) continue
    state.articles.push({
      id: uid(), bexioId: a.id, importId, code: a.intern_code || '', libelle: a.intern_name || texteBrut(a.intern_description) || 'Article',
      unite: unite.get(a.unit_id) || 'pce', prix: r2(nombre(a.sale_price)), codeTva: codeFish(a.tax_id), compte: '',
    })
    compter('Articles')
  }

  // 4. Devis et factures (avec positions)
  const lignesDe = (doc) => {
    const lignes = []
    let remise = { mode: 'pourcent', valeur: 0 }
    for (const p of [...(doc.positions || [])].sort((a, b) => nombre(a.internal_pos ?? a.pos) - nombre(b.internal_pos ?? b.pos))) {
      const type = p.type || ''
      if (/Text/i.test(type)) { const t = texteBrut(p.text); if (t) lignes.push({ id: uid(), type: 'texte', libelle: t }); continue }
      if (/Discount/i.test(type)) { remise = p.is_percentual ? { mode: 'pourcent', valeur: nombre(p.value) } : { mode: 'montant', valeur: nombre(p.value) }; continue }
      if (/Subtotal|Pagebreak/i.test(type)) continue
      const compte = noCompte.get(p.account_id) || state.parametres.comptes.ventes
      assurerCompte(compte)
      lignes.push({
        id: uid(), type: 'article', libelle: texteBrut(p.text) || 'Position',
        quantite: nombre(p.amount) || 1, unite: p.unit_name || unite.get(p.unit_id) || '',
        prix: r2(nombre(p.unit_price)), remise: nombre(p.discount_in_percent),
        codeTva: codeFish(p.tax_id), compte,
      })
    }
    return { lignes: lignes.length ? lignes : [{ id: uid(), type: 'article', libelle: doc.title || 'Reprise', quantite: 1, unite: '', prix: r2(nombre(doc.total)), remise: 0, codeTva: '', compte: state.parametres.comptes.ventes }], remise }
  }

  const STATUT_DEVIS = { 1: 'brouillon', 2: 'envoye', 3: 'accepte', 4: 'refuse' }
  for (const o of d.devis || []) {
    if (state.documents.some((x) => x.bexioId === o.id && x.type === 'devis')) continue
    const { lignes, remise } = lignesDe(o)
    state.documents.push({
      id: uid(), bexioId: o.id, importId, type: 'devis', numero: o.document_nr || null,
      statut: STATUT_DEVIS[o.kb_item_status_id] || 'envoye',
      date: date(o.is_valid_from) || today(), echeance: date(o.is_valid_until) || date(o.is_valid_from) || today(),
      contactId: contactFish.get(o.contact_id) || null, titre: o.title || '',
      prixTTC: o.mwst_is_net === false || o.mwst_type === 0, lignes, remise, arrondi: false,
      introduction: texteBrut(o.header), conclusion: texteBrut(o.footer),
      reference: '', paiements: [], origineId: null, factureId: null, avoirPour: null, creeLe: new Date().toISOString(),
    })
    compter('Devis')
  }

  // Factures : reprises (déjà dans le journal Bexio) — seuls les brouillons restent à émettre dans Fish
  for (const f of d.factures || []) {
    if (state.documents.some((x) => x.bexioId === f.id && x.type === 'facture')) continue
    const brouillon = f.kb_item_status_id === 7
    const annulee = [19, 31, 32].includes(f.kb_item_status_id)
    const { lignes, remise } = lignesDe(f)
    const doc = {
      id: uid(), bexioId: f.id, importId, type: 'facture', numero: f.document_nr || null,
      statut: brouillon ? 'brouillon' : annulee ? 'annule' : 'emis', reprise: !brouillon,
      date: date(f.is_valid_from) || today(), echeance: date(f.is_valid_to) || date(f.is_valid_from) || today(),
      contactId: contactFish.get(f.contact_id) || null, titre: f.title || '',
      prixTTC: f.mwst_is_net === false || f.mwst_type === 0, lignes, remise, arrondi: false,
      introduction: texteBrut(f.header), conclusion: texteBrut(f.footer),
      reference: '', paiements: [], origineId: null, factureId: null, avoirPour: null, creeLe: new Date().toISOString(),
    }
    state.documents.push(doc)
    if (!brouillon && !annulee) {
      // Payé = total Fish − montant restant selon Bexio : le solde affiché est exactement celui de Bexio
      const totalFish = calculs.value.get(doc.id)?.total ?? nombre(f.total)
      const restant = f.total_remaining_payments != null ? nombre(f.total_remaining_payments) : (f.kb_item_status_id === 9 ? 0 : nombre(f.total))
      const paye = r2(totalFish - restant)
      if (paye > 0.004) doc.paiements.push({ id: uid(), date: doc.date, montant: paye, compte: null, libelle: 'Payé dans Bexio' })
    }
    compter('Factures')
  }

  // 5. Factures fournisseurs (reprises)
  for (const b of d.achats || []) {
    if (state.achats.some((x) => x.bexioId === b.id)) continue
    const total = r2(nombre(b.amount_calc ?? b.gross ?? b.total ?? b.amount))
    if (!total) continue
    const statut = String(b.status || '').toUpperCase()
    const brouillon = statut.startsWith('DRAFT')
    const restant = b.pending_amount != null ? nombre(b.pending_amount) : /PAID/.test(statut) && !/PARTIAL/.test(statut) ? 0 : total
    const fournisseur = b.supplier_id ?? b.contact_id
    marquerType(fournisseur, 'fournisseur')
    const dt = date(b.bill_date || b.document_date) || today()
    state.achats.push({
      id: uid(), bexioId: b.id, importId, reprise: !brouillon,
      numero: attribuerNumero(state.parametres.numerotation.achat, dt, new Set(state.achats.map((x) => x.numero))),
      statut: brouillon ? 'brouillon' : 'enregistre',
      contactId: contactFish.get(fournisseur) || null, numeroFournisseur: b.vendor_ref || b.document_no || '',
      date: dt, echeance: date(b.due_date) || dt, reference: b.qr_bill_information?.reference || '', iban: '', titre: b.title || '',
      lignes: [{ id: uid(), libelle: b.title || 'Reprise Bexio', montant: total, compte: state.parametres.comptes.achats, codeTva: '' }],
      piece: '', creeLe: new Date().toISOString(),
      paiements: total - restant > 0.004 ? [{ id: uid(), date: dt, montant: r2(total - restant), compte: null, libelle: 'Payé dans Bexio' }] : [],
    })
    compter('Factures fournisseurs')
  }

  // 6. Journal : source unique de la comptabilité (bilan et résultat en découlent)
  for (const e of d.journal || []) {
    if (state.ecritures.some((x) => x.bexioId === e.id)) continue
    const debit = noCompte.get(e.debit_account_id)
    const credit = noCompte.get(e.credit_account_id)
    let montant = r2(nombre(e.base_currency_amount ?? e.amount))
    if (!debit || !credit || !montant || debit === credit) continue
    assurerCompte(debit); assurerCompte(credit)
    let [db, cr] = [debit, credit]
    if (montant < 0) { [db, cr] = [credit, debit]; montant = -montant }
    state.ecritures.push({
      id: uid(), bexioId: e.id, importId, numero: e.ref_id ? `BX-${e.ref_id}` : 'BX', date: date(e.date),
      libelle: texteBrut(e.description), debit: db, credit: cr, montant, codeTva: '',
    })
    compter('Écritures')
  }

  const total = Object.values(stats).reduce((s, n) => s + n, 0)
  state.importsDonnees = state.importsDonnees || []
  state.importsDonnees.unshift({ id: importId, type: 'bexio', fichier: 'API Bexio', date: new Date().toISOString(), importees: total, ignorees: 0, detail: stats })
  return stats
}
