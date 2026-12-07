// Import / export des données (CSV et Excel), notamment pour reprendre les données de Bexio.
import {
  state, calculs, contactDe, creerContact, separerRue, separerLocalite, nomCompte,
} from '../store.js'
import { journal } from './compta.js'
import { attribuerNumero } from './numbering.js'
import { lireCSV } from './camt.js'
import { uid, r2, today, parseDate, parseMontant, nomContact, dateCH } from './format.js'

// ── Lecture d'un fichier (CSV ou Excel) → { colonnes, lignes } ──
export async function lireTableau(fichier) {
  if (/\.(xlsx|xls|ods)$/i.test(fichier.name)) {
    const XLSX = await import('xlsx')
    const wb = XLSX.read(await fichier.arrayBuffer(), { type: 'array', cellDates: true })
    const ws = wb.Sheets[wb.SheetNames[0]]
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, dateNF: 'yyyy-mm-dd', defval: '' })
      .map((r) => r.map((c) => String(c ?? '').trim()))
      .filter((r) => r.some((c) => c))
    // En-tête = première ligne avec au moins 2 cellules texte
    const iEntete = Math.max(0, rows.findIndex((r) => r.filter((c) => c && isNaN(parseMontant(c) || NaN)).length >= 2))
    return { colonnes: rows[iEntete] || [], lignes: rows.slice(iEntete + 1) }
  }
  return lireCSV(await fichier.text())
}

// ── Définition des types d'import ──
// detect : expressions reconnaissant les en-têtes Bexio (FR / DE / EN) et usuels
export const TYPES = {
  comptes: {
    titre: 'Plan comptable',
    aide: 'Bexio : Comptabilité › Plan comptable › Exporter.',
    champs: [
      ['numero', 'Numéro *', /^(n[°o]|nr|num[ée]ro|konto|compte|account)/i],
      ['nom', 'Libellé *', /libell|d[ée]signation|bezeichnung|nom|name|titre/i],
      ['type', 'Type', /type|art|kategorie|cat[ée]gorie/i],
    ],
  },
  contacts: {
    titre: 'Contacts',
    aide: 'Bexio : Contacts › Exporter (CSV ou Excel).',
    champs: [
      ['numero', 'N° de contact', /(n[°o]|nr|num).*contact|kontakt.*n|^n[°o]$|^nr\.?$/i],
      ['nature', 'Type (entreprise / personne)', /type|art/i],
      ['societe', 'Nom / société *', /entreprise|firma|soci[ée]t|company|^nom ?1|^name ?1|raison/i],
      ['prenom', 'Prénom', /pr[ée]nom|vorname|first|^nom ?2|^name ?2/i],
      ['nom', 'Nom de famille', /^nom$|nachname|last ?name|nom de famille/i],
      ['civilite', 'Civilité', /civil|anrede|salut|titre/i],
      ['rue', 'Rue (avec ou sans n°)', /rue|stra(ss|ß)e|street|adresse|address/i],
      ['numeroRue', 'N° de rue', /hausn|n[°o] de rue|house/i],
      ['npa', 'NPA', /npa|plz|zip|postal|code postal/i],
      ['localite', 'Localité', /lieu|localit|^ort|ville|city/i],
      ['pays', 'Pays', /pays|land|country/i],
      ['email', 'E-mail', /mail/i],
      ['telephone', 'Téléphone', /t[ée]l[ée]phone|telefon|phone|fixe/i],
      ['ide', 'IDE / N° TVA', /\bide\b|uid|mwst|n[°o] tva/i],
      ['notes', 'Remarques', /remarque|bemerk|note|comment/i],
    ],
    options: [['typeContact', 'Importer comme', [['client', 'Clients'], ['fournisseur', 'Fournisseurs'], ['les deux', 'Clients et fournisseurs']]]],
  },
  articles: {
    titre: 'Articles',
    aide: 'Bexio : Articles › Exporter.',
    champs: [
      ['code', 'Code / n° d\'article', /code|artikel.?n|n[°o].*article|internal|sku|r[ée]f/i],
      ['libelle', 'Désignation *', /d[ée]signation|libell|bezeichnung|nom|name|titre|intitul/i],
      ['unite', 'Unité', /unit[ée]|einheit|unit/i],
      ['prix', 'Prix de vente', /prix.*vente|verkauf|sale|prix|preis|price/i],
    ],
  },
  factures: {
    titre: 'Factures clients ouvertes',
    aide: 'Bexio : Ventes › Factures, filtre « ouvertes » › Exporter. Importées en reprise : non recomptabilisées (déjà dans le journal ou les soldes d\'ouverture), mais suivies et rapprochables.',
    champs: [
      ['numero', 'N° de facture *', /^(n[°o]|nr|nummer|num[ée]ro|document|rechnung)/i],
      ['date', 'Date', /^date|datum/i],
      ['echeance', 'Échéance', /[ée]ch[ée]ance|f[äa]llig|due|zahlbar/i],
      ['contact', 'Client *', /contact|client|kunde|kontakt|destinataire/i],
      ['titre', 'Titre', /titre|titel|objet|title|betreff/i],
      ['total', 'Total TTC *', /total|montant|betrag|amount/i],
      ['ouvert', 'Montant ouvert', /ouvert|offen|open|solde|restant|reste/i],
      ['reference', 'Référence QR / RF', /r[ée]f[ée]rence|referenz|esr|qr/i],
    ],
  },
  achats: {
    titre: 'Factures fournisseurs ouvertes',
    aide: 'Bexio : Achats › Factures fournisseurs, filtre « ouvertes » › Exporter. Importées en reprise, comme les factures clients.',
    champs: [
      ['numero', 'N° de facture *', /^(n[°o]|nr|nummer|num[ée]ro|document|rechnung)/i],
      ['date', 'Date', /^date|datum/i],
      ['echeance', 'Échéance', /[ée]ch[ée]ance|f[äa]llig|due|zahlbar/i],
      ['contact', 'Fournisseur *', /fournisseur|lieferant|contact|kontakt|supplier|cr[ée]ancier/i],
      ['titre', 'Titre', /titre|titel|objet|title/i],
      ['total', 'Total TTC *', /total|montant|betrag|amount/i],
      ['ouvert', 'Montant ouvert', /ouvert|offen|open|solde|restant/i],
      ['reference', 'Référence de paiement', /r[ée]f[ée]rence|referenz|esr|qr/i],
    ],
  },
  journal: {
    titre: 'Journal comptable',
    aide: 'Bexio : Comptabilité › Journal › Exporter, pour l\'exercice en cours. Alternative : saisir les soldes d\'ouverture (Paramètres › Plan comptable).',
    champs: [
      ['date', 'Date *', /^date|datum/i],
      ['piece', 'N° de pièce', /pi[èe]ce|beleg|r[ée]f|^n[°o]|^nr/i],
      ['libelle', 'Libellé', /description|libell|texte|text|beschreibung|buchungstext/i],
      ['debit', 'Compte débit *', /d[ée]bit|soll/i],
      ['credit', 'Compte crédit *', /cr[ée]dit|haben/i],
      ['montant', 'Montant *', /montant|betrag|amount|total/i],
      ['codeTva', 'Code TVA', /tva|mwst|vat|steuer/i],
    ],
    options: [['tva', 'Codes TVA', [['oui', 'Appliquer (montants TTC, TVA ventilée)'], ['non', 'Ignorer (montants tels quels)']]]],
  },
}

export function detecterMapping(type, colonnes) {
  const mapping = {}
  const pris = new Set()
  for (const [k, , re] of TYPES[type].champs) {
    const i = colonnes.findIndex((c, j) => !pris.has(j) && re.test(String(c).trim()))
    mapping[k] = i >= 0 ? i : ''
    if (i >= 0) pris.add(i)
  }
  return mapping
}

const val = (row, mapping, k) => (mapping[k] === '' || mapping[k] == null ? '' : String(row[mapping[k]] ?? '').trim())
const numeroCompte = (s) => (String(s).match(/^\s*(\d{3,6})/) || [])[1] || ''
const typeParClasse = (n) => ({ 1: 'actif', 2: 'passif', 3: 'produit', 9: 'passif' }[String(n)[0]] || 'charge')
const normNom = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim()

function trouverOuCreerContact(nomBrut, type, importId) {
  const n = normNom(nomBrut)
  if (!n) return null
  const existant = state.contacts.find((c) => normNom(nomContact(c)) === n || normNom([c.prenom, c.nom].join(' ')) === n || normNom([c.nom, c.prenom].join(' ')) === n)
  if (existant) {
    if (existant.type !== type && existant.type !== 'les deux') existant.type = 'les deux'
    return existant
  }
  return creerContact({ type, societe: nomBrut.trim(), importId })
}

/** Importe les lignes ; renvoie { importees, ignorees, messages[] } */
export function importer(type, lignes, mapping, options = {}, fichier = '') {
  const importId = uid()
  const v = (row, k) => val(row, mapping, k)
  let importees = 0, ignorees = 0
  const messages = []

  if (type === 'comptes') {
    for (const row of lignes) {
      const numero = numeroCompte(v(row, 'numero'))
      const nom = v(row, 'nom')
      if (!numero || !nom) { ignorees++; continue }
      const t = v(row, 'type').toLowerCase()
      const typeC = /actif|aktiv|asset/.test(t) ? 'actif' : /passif|passiv|liab/.test(t) ? 'passif' : /produit|ertrag|revenue|income/.test(t) ? 'produit' : /charge|aufwand|expense/.test(t) ? 'charge' : typeParClasse(numero)
      const c = state.comptes.find((x) => x.numero === numero)
      if (c) c.nom = nom
      else state.comptes.push({ numero, nom, type: typeC, actif: true, importId })
      importees++
    }
  }

  if (type === 'contacts') {
    for (const row of lignes) {
      let societe = v(row, 'societe'), prenom = v(row, 'prenom'), nom = v(row, 'nom')
      if (!societe && !nom && !prenom) { ignorees++; continue }
      // Bexio : « Nom 1 » = société ou nom de famille selon le type de contact
      if (/pers|privat/i.test(v(row, 'nature')) && !nom) { nom = societe; societe = '' }
      let rue = v(row, 'rue'), numeroRue = v(row, 'numeroRue')
      if (rue && !numeroRue) ({ rue, numeroRue } = separerRue(rue))
      let npa = v(row, 'npa'), localite = v(row, 'localite')
      if (localite && !npa) ({ npa, localite } = separerLocalite(localite))
      const cle = normNom([societe, prenom, nom].join(' ')) + '|' + npa
      if (state.contacts.some((c) => normNom([c.societe, c.prenom, c.nom].join(' ')) + '|' + c.npa === cle)) { ignorees++; continue }
      const pays = (v(row, 'pays') || 'CH').toUpperCase()
      creerContact({
        type: options.typeContact || 'client', societe, prenom, nom, civilite: v(row, 'civilite'), rue, numeroRue, npa, localite,
        pays: /suisse|schweiz|switz/i.test(pays) ? 'CH' : pays.slice(0, 2),
        email: v(row, 'email'), telephone: v(row, 'telephone'), ide: v(row, 'ide'), notes: v(row, 'notes'), importId,
        ...(v(row, 'numero') ? { numero: v(row, 'numero') } : {}),
      })
      importees++
    }
  }

  if (type === 'articles') {
    for (const row of lignes) {
      const libelle = v(row, 'libelle')
      if (!libelle) { ignorees++; continue }
      const code = v(row, 'code')
      if (code && state.articles.some((a) => a.code === code)) { ignorees++; continue }
      state.articles.push({
        id: uid(), code, libelle, unite: v(row, 'unite') || 'pce', prix: r2(parseMontant(v(row, 'prix'))),
        codeTva: state.parametres.tva.assujetti ? state.parametres.tva.codeVenteDefaut : '', compte: '', importId,
      })
      importees++
    }
  }

  if (type === 'factures' || type === 'achats') {
    const estAchat = type === 'achats'
    const liste = estAchat ? state.achats : state.documents
    for (const row of lignes) {
      const numero = v(row, 'numero')
      const total = r2(parseMontant(v(row, 'total')))
      const ouvertBrut = v(row, 'ouvert')
      const ouvert = ouvertBrut === '' ? total : r2(parseMontant(ouvertBrut))
      if (!numero || !total || !v(row, 'contact')) { ignorees++; continue }
      if (liste.some((d) => (estAchat ? d.numeroFournisseur === numero : d.numero === numero))) { ignorees++; messages.push(`${numero} existe déjà`); continue }
      const contact = trouverOuCreerContact(v(row, 'contact'), estAchat ? 'fournisseur' : 'client', importId)
      const date = parseDate(v(row, 'date')) || today()
      const echeance = parseDate(v(row, 'echeance')) || date
      const dejaPaye = r2(total - ouvert)
      const paiements = dejaPaye > 0.004 ? [{ id: uid(), date, montant: dejaPaye, compte: null, libelle: 'Payé avant la reprise' }] : []
      const commun = { id: uid(), reprise: true, importId, contactId: contact.id, date, echeance, titre: v(row, 'titre'), reference: v(row, 'reference').replace(/\s/g, ''), paiements, creeLe: new Date().toISOString() }
      if (estAchat) {
        state.achats.push({
          ...commun, statut: 'enregistre', numeroFournisseur: numero, iban: '', piece: '',
          numero: attribuerNumero(state.parametres.numerotation.achat, date, new Set(state.achats.map((a) => a.numero))),
          lignes: [{ id: uid(), libelle: `Reprise ${numero}`, montant: total, compte: state.parametres.comptes.achats, codeTva: '' }],
        })
      } else {
        state.documents.push({
          ...commun, type: 'facture', numero, statut: 'emis', prixTTC: true, typeReference: /^RF/i.test(v(row, 'reference')) ? 'SCOR' : 'QRR',
          lignes: [{ id: uid(), type: 'article', libelle: v(row, 'titre') || `Reprise facture ${numero}`, quantite: 1, unite: '', prix: total, remise: 0, codeTva: '', compte: state.parametres.comptes.ventes }],
          remise: { mode: 'pourcent', valeur: 0 }, arrondi: false, introduction: '', conclusion: '', origineId: null, factureId: null, avoirPour: null,
        })
      }
      importees++
    }
  }

  if (type === 'journal') {
    const avecTva = options.tva !== 'non'
    const nouveaux = new Set()
    for (const row of lignes) {
      const date = parseDate(v(row, 'date'))
      const debit = numeroCompte(v(row, 'debit'))
      const credit = numeroCompte(v(row, 'credit'))
      let montant = r2(parseMontant(v(row, 'montant')))
      if (!date || !debit || !credit || !montant || debit === credit) { ignorees++; continue }
      let [d, c] = [debit, credit]
      if (montant < 0) { [d, c] = [credit, debit]; montant = -montant }
      for (const [n, brut] of [[debit, v(row, 'debit')], [credit, v(row, 'credit')]]) {
        if (!state.comptes.some((x) => x.numero === n)) {
          state.comptes.push({ numero: n, nom: brut.replace(/^\s*\d+\s*[-–:]?\s*/, '') || `Compte ${n}`, type: typeParClasse(n), actif: true, importId })
          nouveaux.add(n)
        }
      }
      const code = avecTva ? v(row, 'codeTva').toUpperCase().replace(/\s/g, '') : ''
      state.ecritures.push({
        id: uid(), numero: v(row, 'piece') || 'IMP', date, libelle: v(row, 'libelle'), debit: d, credit: c, montant,
        codeTva: state.codesTva.some((x) => x.id === code) ? code : '', importId,
      })
      if (code && !state.codesTva.some((x) => x.id === code)) messages.push(`Code TVA inconnu « ${code} » ignoré`)
      importees++
    }
    if (nouveaux.size) messages.push(`${nouveaux.size} compte(s) ajouté(s) au plan comptable : ${[...nouveaux].join(', ')}`)
  }

  state.importsDonnees = state.importsDonnees || []
  state.importsDonnees.unshift({ id: importId, type, fichier, date: new Date().toISOString(), importees, ignorees })
  return { importees, ignorees, messages: [...new Set(messages)].slice(0, 12) }
}

// Annule un import : supprime tout ce qu'il a créé (sauf les éléments déjà utilisés ailleurs)
export function annulerImport(importId) {
  const garder = (x) => x.importId !== importId
  const contactsUtilises = new Set([...state.documents, ...state.achats].filter(garder).map((d) => d.contactId))
  const docsSupprimes = new Set([...state.documents, ...state.achats].filter((d) => !garder(d)).map((d) => d.id))
  // Les rapprochements bancaires vers ces pièces sont annulés
  for (const tx of state.transactions) {
    if ((tx.allocations || []).some((a) => docsSupprimes.has(a.id))) { tx.allocations = []; tx.statut = 'ouverte' }
  }
  state.documents = state.documents.filter(garder)
  state.achats = state.achats.filter(garder)
  state.ecritures = state.ecritures.filter(garder)
  state.articles = state.articles.filter(garder)
  state.contacts = state.contacts.filter((c) => garder(c) || contactsUtilises.has(c.id))
  const comptesUtilises = new Set(journal.value.flatMap((e) => e.lignes.map((l) => l.compte)))
  state.comptes = state.comptes.filter((c) => garder(c) || comptesUtilises.has(c.numero))
  state.importsDonnees = (state.importsDonnees || []).filter((i) => i.id !== importId)
}

// ── Exports ──
export const EXPORTS = {
  contacts: ['Contacts', () => [
    ['Numéro', 'Type', 'Société', 'Civilité', 'Prénom', 'Nom', 'Rue', 'N°', 'NPA', 'Localité', 'Pays', 'E-mail', 'Téléphone', 'IDE', 'Délai de paiement', 'IBAN', 'Notes'],
    ...state.contacts.map((c) => [c.numero, c.type, c.societe, c.civilite, c.prenom, c.nom, c.rue, c.numeroRue, c.npa, c.localite, c.pays, c.email, c.telephone, c.ide, c.delaiPaiement ?? '', c.iban, c.notes]),
  ]],
  articles: ['Articles', () => [
    ['Code', 'Désignation', 'Unité', 'Prix', 'Code TVA', 'Compte'],
    ...state.articles.map((a) => [a.code, a.libelle, a.unite, a.prix, a.codeTva, a.compte]),
  ]],
  ventes: ['Ventes', () => [
    ['Type', 'Numéro', 'Date', 'Échéance', 'Client', 'Titre', 'Total HT', 'TVA', 'Total TTC', 'Payé', 'Solde', 'Statut', 'Référence'],
    ...state.documents.map((d) => { const c = calculs.value.get(d.id); return [d.type, d.numero || '', dateCH(d.date), dateCH(d.echeance), nomContact(contactDe(d)), d.titre, c.totalHT, c.totalTVA, c.total, c.paye, c.solde, c.statutAffiche, d.reference || ''] }),
  ]],
  positions: ['Positions', () => [
    ['Type', 'Numéro', 'Date', 'Client', 'Désignation', 'Quantité', 'Unité', 'Prix', 'Remise %', 'Code TVA', 'Compte'],
    ...state.documents.flatMap((d) => d.lignes.filter((l) => l.type !== 'texte').map((l) => [d.type, d.numero || '', dateCH(d.date), nomContact(contactDe(d)), l.libelle, l.quantite, l.unite, l.prix, l.remise || 0, l.codeTva, l.compte])),
  ]],
  achats: ['Achats', () => [
    ['Numéro', 'N° fournisseur', 'Date', 'Échéance', 'Fournisseur', 'Objet', 'Total HT', 'TVA', 'Total TTC', 'Payé', 'Solde', 'Statut'],
    ...state.achats.map((a) => { const c = calculs.value.get(a.id); return [a.numero || '', a.numeroFournisseur, dateCH(a.date), dateCH(a.echeance), nomContact(contactDe(a)), a.titre, c.totalHT, c.totalTVA, c.total, c.paye, c.solde, c.statutAffiche] }),
  ]],
  journal: ['Journal', () => [
    ['Date', 'Pièce', 'Libellé', 'Compte', 'Libellé du compte', 'Débit', 'Crédit', 'Source'],
    ...journal.value.flatMap((e) => e.lignes.map((l) => [dateCH(e.date), e.piece, e.libelle, l.compte, nomCompte(l.compte).slice(l.compte.length + 1), l.debit || '', l.credit || '', e.source.type])),
  ]],
  banque: ['Banque', () => [
    ['Compte', 'Date', 'Valeur', 'Montant', 'Contrepartie', 'Libellé', 'Référence', 'Statut'],
    ...state.transactions.map((t) => [state.comptesBancaires.find((b) => b.id === t.compteBancaireId)?.nom || '', dateCH(t.date), dateCH(t.valeur), t.montant, t.contrepartie, t.libelle, t.reference, t.statut]),
  ]],
  comptes: ['Plan comptable', () => [
    ['Numéro', 'Libellé', 'Type', 'Actif'],
    ...[...state.comptes].sort((a, b) => a.numero.localeCompare(b.numero)).map((c) => [c.numero, c.nom, c.type, c.actif !== false ? 'oui' : 'non']),
  ]],
}

export const versCSV = (lignes) => '﻿' + lignes
  .map((l) => l.map((c) => {
    const s = c == null ? '' : typeof c === 'number' ? String(r2(c)) : String(c)
    return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }).join(';'))
  .join('\r\n')

export async function versExcel(cles) {
  const XLSX = await import('xlsx')
  const wb = XLSX.utils.book_new()
  for (const k of cles) {
    const [nom, f] = EXPORTS[k]
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(f()), nom.slice(0, 31))
  }
  return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }))
}
