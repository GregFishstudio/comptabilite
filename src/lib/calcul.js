// Calcul des montants d'un document de vente ou d'achat, ventilés par code TVA et compte.
import { r2, r05 } from './format.js'

export const totalLigne = (l) =>
  l.type === 'texte' ? 0 : r2((Number(l.quantite) || 0) * (Number(l.prix) || 0) * (1 - (Number(l.remise) || 0) / 100))

/**
 * @param doc     document de vente ({ lignes, prixTTC, remise, arrondi })
 * @param ctx     { codesTva: Map, assujetti, comptesVentes }
 * @returns       { sousTotal, remise, groupes[], totalHT, totalTVA, arrondi, total }
 */
export function calculerVente(doc, ctx) {
  const assujetti = ctx.assujetti
  const ttc = assujetti ? doc.prixTTC !== false : true
  const groupes = new Map()
  let sousTotal = 0

  for (const l of doc.lignes || []) {
    if (l.type === 'texte') continue
    const montant = totalLigne(l)
    sousTotal += montant
    const code = assujetti ? (l.codeTva || '') : ''
    const compte = l.compte || ctx.compteVentes
    const cle = `${code}|${compte}`
    const g = groupes.get(cle) || { code, compte, montant: 0 }
    g.montant += montant
    groupes.set(cle, g)
  }
  sousTotal = r2(sousTotal)

  // Remise globale répartie au prorata de chaque groupe
  let remise = 0
  if (doc.remise?.valeur > 0 && sousTotal !== 0) {
    remise = doc.remise.mode === 'montant' ? Number(doc.remise.valeur) : sousTotal * Number(doc.remise.valeur) / 100
    remise = r2(Math.min(remise, sousTotal))
  }

  const res = []
  let totalHT = 0, totalTVA = 0, totalBrut = 0, remiseRestante = remise
  const liste = [...groupes.values()]
  liste.forEach((g, i) => {
    const part = i === liste.length - 1 ? remiseRestante : r2(remise * g.montant / sousTotal)
    remiseRestante = r2(remiseRestante - part)
    const montant = r2(g.montant - part)
    const def = g.code ? ctx.codesTva.get(g.code) : null
    const taux = def?.taux ?? 0
    let ht, tva
    if (ttc) { tva = r2(montant * taux / (100 + taux)); ht = r2(montant - tva) }
    else { ht = montant; tva = r2(montant * taux / 100) }
    totalHT += ht; totalTVA += tva; totalBrut += ht + tva
    res.push({ code: g.code, taux, compte: g.compte, ht, tva, ttc: r2(ht + tva) })
  })

  totalBrut = r2(totalBrut)
  const arrondi = doc.arrondi ? r2(r05(totalBrut) - totalBrut) : 0
  return {
    sousTotal,
    remise,
    groupes: res,
    totalHT: r2(totalHT),
    totalTVA: r2(totalTVA),
    arrondi,
    total: r2(totalBrut + arrondi),
    prixTTC: ttc,
  }
}

// Achats : lignes saisies TTC { montant, codeTva, compte }
export function calculerAchat(achat, ctx) {
  const groupes = []
  let total = 0, totalTVA = 0
  for (const l of achat.lignes || []) {
    const montant = r2(l.montant)
    const def = ctx.assujetti && l.codeTva ? ctx.codesTva.get(l.codeTva) : null
    const taux = def?.taux ?? 0
    const tva = r2(montant * taux / (100 + taux))
    groupes.push({ code: def ? l.codeTva : '', taux, compte: l.compte, ht: r2(montant - tva), tva, ttc: montant })
    total += montant; totalTVA += tva
  }
  return { groupes, total: r2(total), totalTVA: r2(totalTVA), totalHT: r2(total - totalTVA) }
}
