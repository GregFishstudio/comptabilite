// Lecture des relevés bancaires ISO 20022 : camt.053 (relevé), camt.054 (avis), camt.052 (rapport).
// Indépendant de la version du schéma : on navigue par nom local des balises.
import { r2, parseDate, parseMontant } from './format.js'

const enfants = (el, nom) => (el ? [...el.children].filter((c) => c.localName === nom) : [])
const enfant = (el, ...chemin) => {
  let cur = el
  for (const nom of chemin) {
    cur = enfants(cur, nom)[0]
    if (!cur) return null
  }
  return cur
}
const texte = (el, ...chemin) => enfant(el, ...chemin)?.textContent?.trim() ?? ''
const descendants = (el, nom) => (el ? [...el.getElementsByTagNameNS('*', nom)] : [])

const dateDe = (el) => (texte(el, 'Dt') || texte(el, 'DtTm')).slice(0, 10)

function nomPartie(rltd, role) {
  // camt v2–v4 : Dbtr/Nm ; v8+ : Dbtr/Pty/Nm
  const p = enfant(rltd, role)
  return texte(p, 'Nm') || texte(p, 'Pty', 'Nm') || ''
}

function lireDetails(tx, sens) {
  const rmt = enfant(tx, 'RmtInf')
  const ref = texte(rmt, 'Strd', 'CdtrRefInf', 'Ref')
  const ustrd = enfants(rmt, 'Ustrd').map((u) => u.textContent.trim()).join(' ')
  const rltd = enfant(tx, 'RltdPties')
  const contrepartie = sens > 0 ? nomPartie(rltd, 'Dbtr') : nomPartie(rltd, 'Cdtr')
  const info = texte(tx, 'AddtlTxInf')
  const refs = enfant(tx, 'Refs')
  const idTx = texte(refs, 'AcctSvcrRef') || texte(refs, 'EndToEndId') || ''
  const montantTx = texte(tx, 'Amt') || texte(tx, 'AmtDtls', 'TxAmt', 'Amt') || texte(tx, 'AmtDtls', 'InstdAmt', 'Amt')
  return { reference: ref, message: ustrd, contrepartie, info, idTx: idTx === 'NOTPROVIDED' ? '' : idTx, montantTx }
}

/**
 * @returns { releves: [{ iban, devise, soldeOuverture, soldeCloture, dateCloture, transactions[] }] }
 */
export function lireCamt(xml) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  if (doc.getElementsByTagName('parsererror').length) throw new Error('Fichier XML illisible.')
  const blocs = [...descendants(doc, 'Stmt'), ...descendants(doc, 'Ntfctn'), ...descendants(doc, 'Rpt')]
  if (!blocs.length) throw new Error('Aucun relevé camt trouvé dans ce fichier.')

  return {
    releves: blocs.map((bloc) => {
      const acct = enfant(bloc, 'Acct')
      const iban = texte(acct, 'Id', 'IBAN')
      const devise = texte(acct, 'Ccy') || 'CHF'
      let soldeOuverture = null, soldeCloture = null, dateCloture = ''
      for (const bal of enfants(bloc, 'Bal')) {
        const code = texte(bal, 'Tp', 'CdOrPrtry', 'Cd')
        const m = parseMontant(texte(bal, 'Amt')) * (texte(bal, 'CdtDbtInd') === 'DBIT' ? -1 : 1)
        if (code === 'OPBD' || code === 'PRCD') soldeOuverture = m
        if (code === 'CLBD') { soldeCloture = m; dateCloture = dateDe(enfant(bal, 'Dt')) }
      }

      const transactions = []
      for (const ntry of enfants(bloc, 'Ntry')) {
        if (texte(ntry, 'Sts') === 'PDNG' || texte(ntry, 'Sts', 'Cd') === 'PDNG') continue
        let sens = texte(ntry, 'CdtDbtInd') === 'DBIT' ? -1 : 1
        if (texte(ntry, 'RvslInd') === 'true') sens = -sens
        const montant = parseMontant(texte(ntry, 'Amt'))
        const date = dateDe(enfant(ntry, 'BookgDt')) || dateDe(enfant(ntry, 'ValDt'))
        const valeur = dateDe(enfant(ntry, 'ValDt')) || date
        const refEntree = texte(ntry, 'AcctSvcrRef')
        const infoEntree = texte(ntry, 'AddtlNtryInf')
        const txs = descendants(ntry, 'TxDtls')

        // Écriture collective : on éclate en une transaction par détail si chaque détail a son montant
        const details = txs.map((t) => lireDetails(t, sens))
        const eclater = details.length > 1 && details.every((d) => d.montantTx)

        if (eclater) {
          details.forEach((d, i) => transactions.push({
            date, valeur,
            montant: r2(sens * parseMontant(d.montantTx)),
            libelle: d.message || d.info || infoEntree,
            contrepartie: d.contrepartie,
            reference: d.reference,
            refBanque: (d.idTx || refEntree) + (d.idTx ? '' : `#${i}`),
          }))
        } else {
          const d = details[0] || {}
          transactions.push({
            date, valeur,
            montant: r2(sens * montant),
            libelle: [d.message, d.info, infoEntree].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(' · '),
            contrepartie: d.contrepartie || '',
            reference: d.reference || '',
            refBanque: refEntree || d.idTx || '',
          })
        }
      }
      return { iban, devise, soldeOuverture, soldeCloture, dateCloture, transactions }
    }),
  }
}

// ── CSV générique ───────────────────────────────────────

export function lireCSV(texteBrut) {
  const lignes = texteBrut.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim())
  if (!lignes.length) return { colonnes: [], lignes: [] }
  const sep = [';', ',', '\t'].map((s) => [s, (lignes[0].match(new RegExp(s === '\t' ? '\t' : '\\' + s, 'g')) || []).length])
    .sort((a, b) => b[1] - a[1])[0][0]
  const decouper = (l) => {
    const res = []; let cur = ''; let q = false
    for (let i = 0; i < l.length; i++) {
      const c = l[i]
      if (c === '"') { if (q && l[i + 1] === '"') { cur += '"'; i++ } else q = !q }
      else if (c === sep && !q) { res.push(cur.trim()); cur = '' }
      else cur += c
    }
    res.push(cur.trim())
    return res
  }
  const rows = lignes.map(decouper)
  return { colonnes: rows[0], lignes: rows.slice(1) }
}

// mapping : { date, libelle, montant?, credit?, debit?, reference? } → indices de colonnes
export function transactionsDepuisCSV(rows, mapping) {
  const v = (row, k) => (mapping[k] === '' || mapping[k] == null ? '' : row[mapping[k]] ?? '')
  return rows.map((row) => {
    let montant
    if (mapping.montant !== '' && mapping.montant != null) montant = parseMontant(v(row, 'montant'))
    else montant = Math.abs(parseMontant(v(row, 'credit'))) - Math.abs(parseMontant(v(row, 'debit')))
    const date = parseDate(v(row, 'date'))
    return {
      date, valeur: date,
      montant: r2(montant),
      libelle: v(row, 'libelle'),
      contrepartie: '',
      reference: v(row, 'reference'),
      refBanque: '',
    }
  }).filter((t) => t.date && t.montant !== 0)
}
