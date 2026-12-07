// Moteur comptable : journal en partie double dérivé des pièces, soldes, états financiers et TVA.
import { computed } from 'vue'
import { state, calculs, codesTva, comptesIdx, documentsIdx, achatsIdx, contactDe } from '../store.js'
import { r2, nomContact } from './format.js'
import { calculsFiches, lignesComptablesFiche, libellePeriode } from './personnel.js'

/*
  Écriture : { id, date, piece, libelle, source: { type, id }, lignes: [{ compte, debit, credit }], tva: [{ code, base, montant }] }
  - tva.base   : chiffre d'affaires / dépense hors TVA (TTC en méthode TDFN), signé (+ = augmente)
  - tva.montant: TVA, signée
*/

// Méthode TDFN applicable à une date : seulement à partir de la date de passage (les pièces antérieures restent en méthode effective)
export const methodeTdfn = (date) => {
  const T = state.parametres.tva
  return T.methode === 'tdfn' && (!T.tdfnDepuis || !date || date >= T.tdfnDepuis)
}
const tdfn = methodeTdfn

function ventilerTva(groupes, sens, lignes, tva, compteContrepartie, totalSigne, date) {
  // sens = +1 pour une facture (crédit produits), -1 pour un avoir
  lignes.push(sens > 0 ? { compte: compteContrepartie, debit: totalSigne, credit: 0 } : { compte: compteContrepartie, debit: 0, credit: totalSigne })
  for (const g of groupes) {
    const code = codesTva.value.get(g.code)
    const montantProduit = tdfn(date) ? g.ttc : g.ht
    if (montantProduit) lignes.push(sens > 0 ? { compte: g.compte, debit: 0, credit: montantProduit } : { compte: g.compte, debit: montantProduit, credit: 0 })
    if (!tdfn(date) && g.tva && code) lignes.push(sens > 0 ? { compte: code.compte, debit: 0, credit: g.tva } : { compte: code.compte, debit: g.tva, credit: 0 })
    if (g.code) tva.push({ code: g.code, base: sens * (tdfn(date) ? g.ttc : g.ht), montant: sens * (tdfn(date) ? 0 : g.tva) })
  }
}

// Ventile un montant TTC selon un code TVA ; sens côté « produit/charge »
function splitTva(montant, codeId) {
  const code = codeId ? codesTva.value.get(codeId) : null
  if (!code || !state.parametres.tva.assujetti) return { net: r2(montant), tva: 0, code: null }
  const tva = r2(montant * code.taux / (100 + code.taux))
  return { net: r2(montant - tva), tva, code }
}

/*
  Écriture simple (banque ou OD) avec TVA éventuelle.
  cotePnl : côté où se trouve le compte de produit/charge, qui est ventilé en net + TVA.
    vente : normal au crédit (CA +), extourne au débit (CA −)
    achat : normal au débit (impôt préalable +), extourne au crédit (−)
*/
function lignesAvecTva(compteDebit, compteCredit, montant, codeId, cotePnl, date) {
  const { net, tva: t, code } = splitTva(montant, codeId)
  if (!code || (tdfn(date) && code.type !== 'vente')) {
    return { lignes: [{ compte: compteDebit, debit: montant, credit: 0 }, { compte: compteCredit, debit: 0, credit: montant }], tva: [] }
  }
  const signe = (code.type === 'vente') === (cotePnl === 'credit') ? 1 : -1
  const netCompta = tdfn(date) ? montant : net
  const tvaCompta = tdfn(date) ? 0 : t
  const lignes = cotePnl === 'credit'
    ? [{ compte: compteDebit, debit: montant, credit: 0 }, { compte: compteCredit, debit: 0, credit: netCompta }, { compte: code.compte, debit: 0, credit: tvaCompta }]
    : [{ compte: compteDebit, debit: netCompta, credit: 0 }, { compte: code.compte, debit: tvaCompta, credit: 0 }, { compte: compteCredit, debit: 0, credit: montant }]
  return { lignes, tva: [{ code: code.id, base: signe * (tdfn(date) ? montant : net), montant: signe * tvaCompta }] }
}

function coteOD(debit, credit, codeId) {
  const code = codesTva.value.get(codeId)
  if (!code) return 'credit'
  if (code.type === 'vente') return typeCompte(debit) === 'produit' && typeCompte(credit) !== 'produit' ? 'debit' : 'credit'
  return typeCompte(credit) === 'charge' && typeCompte(debit) !== 'charge' ? 'credit' : 'debit'
}

export const journal = computed(() => {
  const ecritures = []
  const P = state.parametres.comptes
  const banques = new Map(state.comptesBancaires.map((b) => [b.id, b]))

  // 1. Factures et avoirs émis
  for (const d of state.documents) {
    if (d.type === 'devis' || d.statut === 'brouillon' || d.statut === 'annule') continue
    const c = calculs.value.get(d.id)
    if (!c) continue
    const sens = d.type === 'avoir' ? -1 : 1
    const lignes = [], tva = []
    ventilerTva(c.groupes, sens, lignes, tva, P.debiteurs, c.total, d.date)
    if (c.arrondi) lignes.push(sens * c.arrondi > 0 ? { compte: P.arrondi, debit: 0, credit: Math.abs(c.arrondi) } : { compte: P.arrondi, debit: Math.abs(c.arrondi), credit: 0 })
    // Reprise d'un autre logiciel : déjà comptabilisée là-bas (journal ou solde d'ouverture), seuls les paiements comptent
    if (!d.reprise) ecritures.push({
      id: 'doc-' + d.id, date: d.date, piece: d.numero,
      libelle: `${d.type === 'avoir' ? 'Avoir' : 'Facture'} ${nomContact(contactDe(d))}${d.titre ? ' — ' + d.titre : ''}`,
      source: { type: 'document', id: d.id }, lignes, tva,
    })
    // Paiements manuels (caisse, compensation d'avoir exclue : sans mouvement de trésorerie)
    for (const p of d.paiements || []) {
      if (!p.compte) continue
      const l = sens > 0
        ? [{ compte: p.compte, debit: p.montant, credit: 0 }, { compte: P.debiteurs, debit: 0, credit: p.montant }]
        : [{ compte: P.debiteurs, debit: p.montant, credit: 0 }, { compte: p.compte, debit: 0, credit: p.montant }]
      ecritures.push({ id: 'pay-' + p.id, date: p.date, piece: d.numero, libelle: `Paiement ${d.numero} ${p.libelle || ''}`.trim(), source: { type: 'document', id: d.id }, lignes: l, tva: [] })
    }
  }

  // 2. Factures fournisseurs
  for (const a of state.achats) {
    if (a.statut !== 'enregistre') continue
    const c = calculs.value.get(a.id)
    if (!c) continue
    const lignes = [], tva = []
    for (const g of c.groupes) {
      const code = codesTva.value.get(g.code)
      const charge = tdfn(a.date) || !code ? g.ttc : g.ht
      if (charge) lignes.push({ compte: g.compte, debit: charge, credit: 0 })
      if (!tdfn(a.date) && code && g.tva) lignes.push({ compte: code.compte, debit: g.tva, credit: 0 })
      if (code && !tdfn(a.date)) tva.push({ code: g.code, base: g.ht, montant: g.tva })
    }
    lignes.push({ compte: P.creanciers, debit: 0, credit: c.total })
    if (!a.reprise) ecritures.push({
      id: 'ach-' + a.id, date: a.date, piece: a.numero,
      libelle: `Fact. fournisseur ${nomContact(contactDe(a))}${a.numeroFournisseur ? ' n° ' + a.numeroFournisseur : ''}`,
      source: { type: 'achat', id: a.id }, lignes, tva,
    })
    for (const p of a.paiements || []) {
      if (!p.compte) continue
      ecritures.push({ id: 'pay-' + p.id, date: p.date, piece: a.numero, libelle: `Paiement ${a.numero}`, source: { type: 'achat', id: a.id }, lignes: [{ compte: P.creanciers, debit: p.montant, credit: 0 }, { compte: p.compte, debit: 0, credit: p.montant }], tva: [] })
    }
  }

  // 3. Transactions bancaires rapprochées
  for (const tx of state.transactions) {
    if (tx.statut !== 'rapprochee') continue
    const banque = banques.get(tx.compteBancaireId)
    const cb = banque?.compte || '1020'
    for (const [i, al] of (tx.allocations || []).entries()) {
      const m = Math.abs(al.montant)
      const entrant = al.montant > 0
      let lignes = [], tva = [], libelle = tx.contrepartie || tx.libelle, piece = ''
      if (al.type === 'document') {
        const d = documentsIdx.value.get(al.id)
        piece = d?.numero || ''
        libelle = `Paiement ${piece} ${nomContact(contactDe(d))}`
        lignes = entrant
          ? [{ compte: cb, debit: m, credit: 0 }, { compte: P.debiteurs, debit: 0, credit: m }]
          : [{ compte: P.debiteurs, debit: m, credit: 0 }, { compte: cb, debit: 0, credit: m }]
        // Écart soldé (frais déduits, escompte) : positif = encaissé moins que le solde
        const ec = al.ecart?.montant || 0
        if (ec > 0) lignes.push({ compte: al.ecart.compte, debit: ec, credit: 0 }, { compte: P.debiteurs, debit: 0, credit: ec })
        if (ec < 0) lignes.push({ compte: P.debiteurs, debit: -ec, credit: 0 }, { compte: al.ecart.compte, debit: 0, credit: -ec })
      } else if (al.type === 'achat') {
        const a = achatsIdx.value.get(al.id)
        piece = a?.numero || ''
        libelle = `Paiement ${piece} ${nomContact(contactDe(a))}`
        lignes = entrant
          ? [{ compte: cb, debit: m, credit: 0 }, { compte: P.creanciers, debit: 0, credit: m }]
          : [{ compte: P.creanciers, debit: m, credit: 0 }, { compte: cb, debit: 0, credit: m }]
        const ec = al.ecart?.montant || 0
        if (ec > 0) lignes.push({ compte: P.creanciers, debit: ec, credit: 0 }, { compte: al.ecart.compte, debit: 0, credit: ec })
        if (ec < 0) lignes.push({ compte: al.ecart.compte, debit: -ec, credit: 0 }, { compte: P.creanciers, debit: 0, credit: -ec })
      } else {
        libelle = al.libelle || libelle
        ;({ lignes, tva } = entrant ? lignesAvecTva(cb, al.compte, m, al.codeTva, 'credit', tx.date) : lignesAvecTva(al.compte, cb, m, al.codeTva, 'debit', tx.date))
      }
      ecritures.push({ id: `tx-${tx.id}-${i}`, date: tx.date, piece, libelle, source: { type: 'transaction', id: tx.id }, lignes, tva })
    }
  }

  // 4. Salaires validés
  const employes = new Map(state.employes.map((e) => [e.id, e]))
  for (const f of state.fichesSalaire) {
    if (f.statut !== 'valide') continue
    const c = calculsFiches.value.get(f.id)
    const emp = employes.get(f.employeId)
    const nom = emp ? `${emp.prenom} ${emp.nom}` : 'Employé'
    const piece = `SAL-${f.periode}`
    const { salaire, charges } = lignesComptablesFiche(f, c)
    ecritures.push({ id: 'sal-' + f.id, date: f.datePaiement, piece, libelle: `Salaire ${libellePeriode(f.periode)} — ${nom}`, source: { type: 'salaire', id: f.id }, lignes: salaire, tva: [] })
    ecritures.push({ id: 'chs-' + f.id, date: f.datePaiement, piece, libelle: `Charges sociales employeur ${libellePeriode(f.periode)} — ${nom}`, source: { type: 'salaire', id: f.id }, lignes: charges, tva: [] })
    if (f.paiement?.compte) {
      const K = state.parametres.salaires.comptes
      ecritures.push({ id: 'spay-' + f.id, date: f.paiement.date, piece, libelle: `Versement salaire ${libellePeriode(f.periode)} — ${nom}`, source: { type: 'salaire', id: f.id }, lignes: [{ compte: K.aPayer, debit: c.net, credit: 0 }, { compte: f.paiement.compte, debit: 0, credit: c.net }], tva: [] })
    }
  }

  // 5. Écritures manuelles (OD)
  for (const e of state.ecritures) {
    if (!e.debit || !e.credit || !e.montant) continue
    const { lignes, tva } = lignesAvecTva(e.debit, e.credit, r2(e.montant), e.codeTva, coteOD(e.debit, e.credit, e.codeTva), e.date)
    ecritures.push({ id: 'od-' + e.id, date: e.date, piece: e.numero, libelle: e.libelle, source: { type: 'ecriture', id: e.id }, lignes, tva })
  }

  // Nettoyage : lignes nulles, arrondis
  for (const e of ecritures) {
    e.lignes = e.lignes.filter((l) => Math.abs(l.debit) > 0.0001 || Math.abs(l.credit) > 0.0001).map((l) => ({ ...l, debit: r2(l.debit), credit: r2(l.credit) }))
  }
  ecritures.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : String(a.piece).localeCompare(String(b.piece))))
  return ecritures
})

// ── Soldes ──────────────────────────────────────────────
export function mouvements(du, au) {
  const res = new Map()
  for (const e of journal.value) {
    if ((du && e.date < du) || (au && e.date > au)) continue
    for (const l of e.lignes) {
      const m = res.get(l.compte) || { debit: 0, credit: 0 }
      m.debit += l.debit; m.credit += l.credit
      res.set(l.compte, m)
    }
  }
  for (const m of res.values()) { m.debit = r2(m.debit); m.credit = r2(m.credit); m.solde = r2(m.debit - m.credit) }
  return res
}

export const typeCompte = (numero) => comptesIdx.value.get(numero)?.type
  ?? ({ 1: 'actif', 2: 'passif', 3: 'produit' }[String(numero)[0]] || 'charge')

// Solde « naturel » : positif pour un actif/charge débiteur, positif pour un passif/produit créditeur
export const soldeNaturel = (numero, solde) => (['actif', 'charge'].includes(typeCompte(numero)) ? solde : -solde)

export function soldeCompte(numero, au) {
  return mouvements(null, au).get(numero)?.solde ?? 0
}

export function grandLivre(numero, du, au) {
  let ouverture = 0
  const lignes = []
  for (const e of journal.value) {
    if (au && e.date > au) continue
    for (const l of e.lignes) {
      if (l.compte !== numero) continue
      if (du && e.date < du) { ouverture += l.debit - l.credit; continue }
      const contre = e.lignes.filter((x) => x.compte !== numero && (l.debit ? x.credit : x.debit)).map((x) => x.compte)
      lignes.push({ date: e.date, piece: e.piece, libelle: e.libelle, contrepartie: [...new Set(contre)].join(', '), debit: l.debit, credit: l.credit, source: e.source })
    }
  }
  let solde = r2(ouverture)
  for (const l of lignes) { solde = r2(solde + l.debit - l.credit); l.solde = solde }
  return { ouverture: r2(ouverture), lignes, cloture: solde }
}

// Compte de résultat sur une période
export function compteResultat(du, au) {
  const mv = mouvements(du, au)
  const produits = [], charges = []
  for (const c of [...state.comptes].sort((a, b) => a.numero.localeCompare(b.numero))) {
    const m = mv.get(c.numero)
    if (!m || !m.solde) continue
    if (c.type === 'produit') produits.push({ ...c, montant: -m.solde })
    if (c.type === 'charge') charges.push({ ...c, montant: m.solde })
  }
  const totalProduits = r2(produits.reduce((s, x) => s + x.montant, 0))
  const totalCharges = r2(charges.reduce((s, x) => s + x.montant, 0))
  return { produits, charges, totalProduits, totalCharges, resultat: r2(totalProduits - totalCharges) }
}

// Bilan à une date ; le résultat non clôturé est présenté séparément
export function bilan(debutExercice, au) {
  const mv = mouvements(null, au)
  const actifs = [], passifs = []
  for (const c of [...state.comptes].sort((a, b) => a.numero.localeCompare(b.numero))) {
    const m = mv.get(c.numero)
    if (!m || !m.solde) continue
    if (c.type === 'actif') actifs.push({ ...c, montant: m.solde })
    if (c.type === 'passif') passifs.push({ ...c, montant: -m.solde })
  }
  // Comptes utilisés mais absents du plan
  for (const [numero, m] of mv) {
    if (comptesIdx.value.has(numero) || !m.solde) continue
    const t = typeCompte(numero)
    if (t === 'actif') actifs.push({ numero, nom: '(compte inconnu)', montant: m.solde })
    if (t === 'passif') passifs.push({ numero, nom: '(compte inconnu)', montant: -m.solde })
  }
  const resultatExercice = compteResultat(debutExercice, au).resultat
  const veille = new Date(debutExercice + 'T12:00:00'); veille.setDate(veille.getDate() - 1)
  const resultatAnterieur = compteResultat(null, veille.toISOString().slice(0, 10)).resultat
  const totalActifs = r2(actifs.reduce((s, x) => s + x.montant, 0))
  const totalPassifs = r2(passifs.reduce((s, x) => s + x.montant, 0) + resultatExercice + resultatAnterieur)
  return { actifs, passifs, resultatExercice, resultatAnterieur, totalActifs, totalPassifs, ecart: r2(totalActifs - totalPassifs) }
}

// ── TVA ─────────────────────────────────────────────────
export function periodesTva(annee) {
  const p = state.parametres.tva.periodicite
  const Y = String(annee)
  if (p === 'annuelle') return [{ id: `${Y}`, libelle: `Année ${Y}`, du: `${Y}-01-01`, au: `${Y}-12-31` }]
  if (p === 'semestrielle') return [
    { id: `${Y}-S1`, libelle: `1er semestre ${Y}`, du: `${Y}-01-01`, au: `${Y}-06-30` },
    { id: `${Y}-S2`, libelle: `2e semestre ${Y}`, du: `${Y}-07-01`, au: `${Y}-12-31` },
  ]
  return [
    { id: `${Y}-T1`, libelle: `1er trimestre ${Y}`, du: `${Y}-01-01`, au: `${Y}-03-31` },
    { id: `${Y}-T2`, libelle: `2e trimestre ${Y}`, du: `${Y}-04-01`, au: `${Y}-06-30` },
    { id: `${Y}-T3`, libelle: `3e trimestre ${Y}`, du: `${Y}-07-01`, au: `${Y}-09-30` },
    { id: `${Y}-T4`, libelle: `4e trimestre ${Y}`, du: `${Y}-10-01`, au: `${Y}-12-31` },
  ]
}

export function decompteTva(du, au) {
  const parCode = new Map()
  const ecritures = []
  for (const e of journal.value) {
    if (e.date < du || e.date > au || !e.tva?.length) continue
    ecritures.push(e)
    for (const t of e.tva) {
      const x = parCode.get(t.code) || { code: t.code, base: 0, montant: 0 }
      x.base += t.base; x.montant += t.montant
      parCode.set(t.code, x)
    }
  }
  const detail = [...parCode.values()].map((x) => {
    const def = codesTva.value.get(x.code)
    return { ...x, base: r2(x.base), montant: r2(x.montant), def }
  }).sort((a, b) => a.code.localeCompare(b.code))

  const somme = (pred, champ) => r2(detail.filter((x) => x.def && pred(x.def)).reduce((s, x) => s + x[champ], 0))
  const ventes = (d) => d.type === 'vente'
  const chiffres = {}

  if (tdfn(du)) {
    const t1 = Number(state.parametres.tva.tdfnTaux1) || 0
    const t2 = Number(state.parametres.tva.tdfnTaux2) || 0
    chiffres['200'] = somme(ventes, 'base')
    chiffres['220'] = somme((d) => ventes(d) && d.chiffre === '220', 'base')
    chiffres['230'] = somme((d) => ventes(d) && d.chiffre === '230', 'base')
    chiffres['289'] = r2(chiffres['220'] + chiffres['230'])
    chiffres['299'] = r2(chiffres['200'] - chiffres['289'])
    // Par défaut tout le CA imposable au taux 1 ; les codes portant tdfn: 2 vont au taux 2
    const base2 = somme((d) => ventes(d) && d.tdfn === 2, 'base')
    chiffres['322'] = { base: r2(chiffres['299'] - base2), taux: t1, impot: r2((chiffres['299'] - base2) * t1 / 100) }
    chiffres['332'] = { base: base2, taux: t2, impot: r2(base2 * t2 / 100) }
    chiffres['399'] = r2(chiffres['322'].impot + chiffres['332'].impot)
    chiffres['479'] = 0
  } else {
    chiffres['200'] = somme(ventes, 'base')
    chiffres['220'] = somme((d) => ventes(d) && d.chiffre === '220', 'base')
    chiffres['230'] = somme((d) => ventes(d) && d.chiffre === '230', 'base')
    chiffres['289'] = r2(chiffres['220'] + chiffres['230'])
    chiffres['299'] = r2(chiffres['200'] - chiffres['289'])
    for (const ch of ['303', '313', '343']) {
      chiffres[ch] = { base: somme((d) => ventes(d) && d.chiffre === ch, 'base'), impot: somme((d) => ventes(d) && d.chiffre === ch, 'montant') }
    }
    chiffres['399'] = r2(chiffres['303'].impot + chiffres['313'].impot + chiffres['343'].impot)
    chiffres['400'] = somme((d) => d.chiffre === '400', 'montant')
    chiffres['405'] = somme((d) => d.chiffre === '405', 'montant')
    chiffres['479'] = r2(chiffres['400'] + chiffres['405'])
  }
  const solde = r2(chiffres['399'] - chiffres['479'])
  chiffres['500'] = solde > 0 ? solde : 0
  chiffres['510'] = solde < 0 ? -solde : 0
  return { detail, chiffres, ecritures, solde }
}
