// Génération PDF vectorielle des documents de vente (devis, facture, avoir) + QR-facture.
import { jsPDF } from 'jspdf'
import QRCode from 'qrcode'
import { chf, dateCH, adresseContact, nomContact } from './format.js'
import { contenuQR, formaterIban, formaterReference } from './qrbill.js'

const ML = 20          // marge gauche
const MR = 15          // marge droite
const W = 210
const XR = W - MR      // bord droit du contenu
const BAS = 280        // limite basse du contenu (pied de page dessous)
const NOIR = [10, 10, 12]
const GRIS = [110, 114, 120]
const TRAIT = [200, 204, 210]
const BLEU = [16, 40, 77]

// Polices standard PDF = WinAnsi : on remplace les caractères non pris en charge
const txt = (s) => String(s ?? '')
  .replace(/[−–—]/g, '-')
  .replace(/[   ]/g, ' ')
  .replace(/[‘’]/g, "'")
  .replace(/[“”]/g, '"')
  .replace(/[^\x0a\x20-\x7e -ÿŒœ€…]/g, '')

async function logoEnPng(dataUrl) {
  if (!dataUrl) return null
  const img = new Image()
  img.src = dataUrl
  await new Promise((ok, ko) => { img.onload = ok; img.onerror = ko }).catch(() => null)
  if (!img.naturalWidth) return null
  const c = document.createElement('canvas')
  const echelle = Math.min(1, 1200 / img.naturalWidth)
  c.width = Math.round(img.naturalWidth * echelle)
  c.height = Math.round(img.naturalHeight * echelle)
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height)
  return { data: c.toDataURL('image/png'), ratio: c.width / c.height }
}

const TITRES = { devis: 'Devis', facture: 'Facture', avoir: 'Avoir' }

/**
 * @param p {
 *   doc, calc, entreprise, contact, banque, codesTva(Map), assujetti,
 *   qr: { iban, typeRef, reference } | null
 * }
 * @returns jsPDF
 */
export async function genererPdfDocument(p) {
  const { doc, calc, entreprise: E, contact, codesTva } = p
  const pdf = new jsPDF({ unit: 'mm', format: 'a4', compress: true })
  pdf.setLineHeightFactor(1.25)
  const logo = await logoEnPng(E.logo)

  const set = (taille, style = 'normal', couleur = NOIR) => {
    pdf.setFont('helvetica', style); pdf.setFontSize(taille); pdf.setTextColor(...couleur)
  }
  const ligneH = (y, x1 = ML, x2 = XR, couleur = TRAIT, ep = 0.2) => {
    pdf.setDrawColor(...couleur); pdf.setLineWidth(ep); pdf.line(x1, y, x2, y)
  }

  // ── En-tête page 1 ─────────────────────────────────
  let yEntete = 15
  if (logo) {
    const h = Math.min(Number(E.logoHauteur) || 22, 35)
    const w = Math.min(h * logo.ratio, 80)
    pdf.addImage(logo.data, 'PNG', ML, yEntete, w, w / logo.ratio)
  } else {
    set(15, 'bold', BLEU)
    pdf.text(txt(E.nom), ML, yEntete + 6)
  }

  // Coordonnées entreprise (haut droite)
  set(8, 'normal', GRIS)
  const coord = [
    E.nom,
    [E.rue, E.numeroRue].filter(Boolean).join(' '),
    [E.npa, E.localite].filter(Boolean).join(' '),
    E.telephone, E.email, E.web,
  ].filter(Boolean)
  set(8, 'bold', NOIR)
  pdf.text(txt(coord[0] || ''), 118, yEntete + 3)
  set(8, 'normal', GRIS)
  coord.slice(1).forEach((l, i) => pdf.text(txt(l), 118, yEntete + 7 + i * 3.8))

  // Ligne expéditeur + adresse destinataire (fenêtre à droite)
  const yAdr = 50
  set(6.5, 'normal', GRIS)
  pdf.text(txt([E.nom, [E.rue, E.numeroRue].filter(Boolean).join(' '), [E.npa, E.localite].filter(Boolean).join(' ')].filter(Boolean).join(' · ')), 118, yAdr - 3)
  set(10, 'normal', NOIR)
  adresseContact(contact).forEach((l, i) => {
    if (i === 0) pdf.setFont('helvetica', 'bold')
    else pdf.setFont('helvetica', 'normal')
    pdf.text(txt(l), 118, yAdr + 2 + i * 4.6)
  })

  // ── Titre & métadonnées ────────────────────────────
  let y = 92
  set(17, 'bold', NOIR)
  const titre = TITRES[doc.type] + (doc.numero ? ' ' + doc.numero : ' (brouillon)')
  pdf.text(txt(titre), ML, y)
  y += 5
  if (doc.titre) { set(10, 'normal', GRIS); pdf.text(txt(doc.titre), ML, y + 1); y += 5 }
  y += 3

  const meta = [['Date', dateCH(doc.date)]]
  if (doc.type === 'facture') meta.push(['Échéance', dateCH(doc.echeance)])
  if (doc.type === 'devis') meta.push(['Valable jusqu\'au', dateCH(doc.echeance)])
  if (contact?.numero) meta.push(['N° client', contact.numero])
  if (p.factureOrigine) meta.push(['Facture d\'origine', p.factureOrigine])
  if (p.assujetti && E.tvaNumero) meta.push(['N° TVA', E.tvaNumero])
  const colW = (XR - ML) / Math.min(meta.length, 5)
  ligneH(y)
  meta.slice(0, 5).forEach(([k, v], i) => {
    set(7, 'normal', GRIS); pdf.text(txt(k.toUpperCase()), ML + i * colW, y + 4.5)
    set(9.5, 'bold', NOIR); pdf.text(txt(v), ML + i * colW, y + 9.5)
  })
  y += 13
  ligneH(y)
  y += 8

  // Texte d'introduction
  if (doc.introduction) {
    set(9.5, 'normal', NOIR)
    const l = pdf.splitTextToSize(txt(doc.introduction), XR - ML)
    pdf.text(l, ML, y)
    y += l.length * 4.4 + 4
  }

  // ── Tableau des positions ──────────────────────────
  const avecRemise = (doc.lignes || []).some((l) => Number(l.remise) > 0)
  const avecTva = p.assujetti && (new Set((doc.lignes || []).filter((l) => l.type !== 'texte').map((l) => l.codeTva))).size > 1
  const cols = {
    pos: ML,
    des: ML + 9,
    qte: 128,
    unite: 130,
    prix: avecRemise ? 152 : 160,
    rem: 164,
    tva: 175,
    total: XR,
  }
  const largeurDes = cols.qte - cols.des - 14

  const entete = () => {
    set(7, 'bold', GRIS)
    pdf.text('POS.', cols.pos, y)
    pdf.text('DÉSIGNATION', cols.des, y)
    pdf.text('QTÉ', cols.qte, y, { align: 'right' })
    pdf.text('UNITÉ', cols.unite, y)
    pdf.text('PRIX', cols.prix, y, { align: 'right' })
    if (avecRemise) pdf.text('REM.', cols.rem, y, { align: 'right' })
    if (avecTva) pdf.text('TVA', cols.tva, y, { align: 'right' })
    pdf.text(`TOTAL ${p.devise || 'CHF'}`, cols.total, y, { align: 'right' })
    y += 2.5
    ligneH(y, ML, XR, NOIR, 0.3)
    y += 5
  }
  const sautPage = (hauteur) => {
    if (y + hauteur <= BAS) return false
    pdf.addPage()
    y = 20
    return true
  }

  entete()
  let pos = 0
  for (const l of doc.lignes || []) {
    if (l.type === 'texte') {
      set(9.5, 'italic', GRIS)
      const lignes = pdf.splitTextToSize(txt(l.libelle), cols.total - cols.des)
      if (sautPage(lignes.length * 4.3 + 2)) entete()
      pdf.text(lignes, cols.des, y)
      y += lignes.length * 4.3 + 2
      continue
    }
    pos++
    set(9.5, 'normal', NOIR)
    const lignes = pdf.splitTextToSize(txt(l.libelle || ''), largeurDes)
    const h = Math.max(1, lignes.length) * 4.3 + 2.2
    if (sautPage(h)) entete()
    set(8.5, 'normal', GRIS); pdf.text(String(pos), cols.pos, y)
    set(9.5, 'normal', NOIR); pdf.text(lignes, cols.des, y)
    const q = Number(l.quantite) || 0
    pdf.text(txt(Number.isInteger(q) ? String(q) : q.toFixed(2)), cols.qte, y, { align: 'right' })
    set(8.5, 'normal', GRIS); pdf.text(txt(l.unite || ''), cols.unite, y)
    set(9.5, 'normal', NOIR); pdf.text(chf(l.prix), cols.prix, y, { align: 'right' })
    if (avecRemise) pdf.text(Number(l.remise) ? `${Number(l.remise)}%` : '', cols.rem, y, { align: 'right' })
    if (avecTva) { set(8.5, 'normal', GRIS); pdf.text(l.codeTva ? `${codesTva.get(l.codeTva)?.taux ?? ''}%` : '', cols.tva, y, { align: 'right' }) }
    set(9.5, 'normal', NOIR)
    const total = (Number(l.quantite) || 0) * (Number(l.prix) || 0) * (1 - (Number(l.remise) || 0) / 100)
    pdf.text(chf(total), cols.total, y, { align: 'right' })
    y += h
    ligneH(y - 3.4, ML, XR, [232, 234, 238], 0.15)
  }

  // ── Totaux ─────────────────────────────────────────
  const lignesTotaux = []
  const ttc = calc.prixTTC
  if (calc.remise) {
    lignesTotaux.push(['Sous-total', chf(calc.sousTotal)])
    lignesTotaux.push([doc.remise?.mode === 'pourcent' ? `Remise ${doc.remise.valeur}%` : 'Remise', '-' + chf(calc.remise)])
  }
  if (p.assujetti) {
    if (!ttc) lignesTotaux.push(['Total hors TVA', chf(calc.totalHT)])
    for (const g of regrouperParTaux(calc.groupes)) {
      if (!g.taux) continue
      lignesTotaux.push([ttc ? `dont TVA ${g.taux}% sur ${chf(g.ht)}` : `TVA ${g.taux}% sur ${chf(g.ht)}`, chf(g.tva), !!ttc])
    }
  }
  if (calc.arrondi) lignesTotaux.push(['Arrondi', chf(calc.arrondi)])

  const hTotaux = lignesTotaux.length * 5 + 14
  sautPage(hTotaux)
  y += 2
  for (const [k, v, discret] of lignesTotaux) {
    set(9, 'normal', discret ? GRIS : NOIR)
    pdf.text(txt(k), 150, y, { align: 'right' })
    pdf.text(txt(v), XR, y, { align: 'right' })
    y += 5
  }
  ligneH(y - 2.5, 105, XR, NOIR, 0.4)
  y += 3
  set(11, 'bold', NOIR)
  const libTotal = `Total ${p.devise || 'CHF'}${p.assujetti ? (ttc || calc.totalTVA ? ' TTC' : '') : ''}`
  pdf.text(txt(libTotal), 150, y, { align: 'right' })
  pdf.text(chf(calc.total), XR, y, { align: 'right' })
  y += 6

  if (doc.type === 'facture' && calc.paye > 0) {
    set(9, 'normal', NOIR)
    pdf.text('Déjà payé', 150, y, { align: 'right' }); pdf.text('-' + chf(calc.paye), XR, y, { align: 'right' }); y += 5
    set(10, 'bold', NOIR)
    pdf.text('Solde à payer', 150, y, { align: 'right' }); pdf.text(chf(calc.solde), XR, y, { align: 'right' }); y += 6
  }
  if (!p.assujetti) {
    set(8, 'normal', GRIS); pdf.text('Non assujetti à la TVA.', ML, y); y += 5
  }

  // Texte de conclusion
  if (doc.conclusion) {
    y += 6
    set(9.5, 'normal', NOIR)
    const l = pdf.splitTextToSize(txt(doc.conclusion), XR - ML)
    sautPage(l.length * 4.4)
    pdf.text(l, ML, y)
    y += l.length * 4.4
  }

  // ── QR-facture ─────────────────────────────────────
  if (p.qr && doc.type === 'facture') {
    const montantQR = calc.paye > 0 ? calc.solde : calc.total
    if (y > 297 - 105 - 6) pdf.addPage()
    await dessinerQrFacture(pdf, {
      iban: p.qr.iban, typeRef: p.qr.typeRef, reference: p.qr.reference,
      montant: montantQR > 0 ? montantQR : 0, devise: p.devise || 'CHF',
      message: `Facture ${doc.numero}`,
      creancier: { nom: E.nom, rue: E.rue, numeroRue: E.numeroRue, npa: E.npa, localite: E.localite, pays: E.pays || 'CH' },
      debiteur: contact ? { nom: nomContact(contact), rue: contact.rue, numeroRue: contact.numeroRue, npa: contact.npa, localite: contact.localite, pays: contact.pays || 'CH' } : null,
    })
  }

  // ── Pied de page sur toutes les pages ──────────────
  const n = pdf.getNumberOfPages()
  const pied = [E.nom, [E.rue, E.numeroRue].filter(Boolean).join(' ') + (E.localite ? ', ' + [E.npa, E.localite].join(' ') : ''), E.ide || '', p.banque?.iban ? 'IBAN ' + formaterIban(p.banque.iban) : '']
    .filter((s) => s && s.trim()).join('  ·  ')
  for (let i = 1; i <= n; i++) {
    pdf.setPage(i)
    // Pas de pied sur une page qui porte la QR-facture en bas
    if (p.qr && doc.type === 'facture' && i === n) {
      set(7, 'normal', GRIS)
      pdf.text(`Page ${i} / ${n}`, XR, 10, { align: 'right' })
      continue
    }
    ligneH(286, ML, XR, TRAIT, 0.2)
    set(7, 'normal', GRIS)
    pdf.text(txt(pied), ML, 290)
    pdf.text(`Page ${i} / ${n}`, XR, 290, { align: 'right' })
  }
  return pdf
}

function regrouperParTaux(groupes) {
  const m = new Map()
  for (const g of groupes) {
    const x = m.get(g.taux) || { taux: g.taux, ht: 0, tva: 0 }
    x.ht += g.ht; x.tva += g.tva
    m.set(g.taux, x)
  }
  return [...m.values()].sort((a, b) => b.taux - a.taux)
}

// ── QR-facture (210 × 105 mm en bas de page) ───────────
export async function dessinerQrFacture(pdf, q) {
  const y0 = 297 - 105
  const set = (taille, style = 'normal') => { pdf.setFont('helvetica', style); pdf.setFontSize(taille); pdf.setTextColor(0, 0, 0) }

  // Lignes de séparation
  pdf.setDrawColor(0, 0, 0); pdf.setLineWidth(0.2)
  pdf.setLineDashPattern([1, 1], 0)
  pdf.line(0, y0, 210, y0)
  pdf.line(62, y0, 62, 297)
  pdf.setLineDashPattern([], 0)
  set(7)
  pdf.setTextColor(110, 114, 120)
  pdf.text('À détacher avant le versement', 105, y0 - 1.5, { align: 'center' })

  const valeurs = (titre, lignes, x, y, tTitre, tVal, interligne) => {
    set(tTitre, 'bold'); pdf.text(titre, x, y)
    set(tVal)
    lignes.filter(Boolean).forEach((l, i) => pdf.text(txt(l), x, y + interligne * (i + 1)))
    return y + interligne * (lignes.filter(Boolean).length + 1) + 1.5
  }
  const adr = (a) => a ? [a.nom, [a.rue, a.numeroRue].filter(Boolean).join(' '), [a.pays && a.pays !== 'CH' ? a.pays + '-' : '', a.npa, ' ', a.localite].join('').trim()] : []
  const montant = q.montant > 0 ? chf(q.montant).replace(/'/g, ' ') : ''
  const coin = (x, y, w, h) => {
    // Cadre à coins (montant / débiteur à compléter à la main)
    pdf.setLineWidth(0.25); const c = 3
    pdf.line(x, y, x + c, y); pdf.line(x, y, x, y + c)
    pdf.line(x + w, y, x + w - c, y); pdf.line(x + w, y, x + w, y + c)
    pdf.line(x, y + h, x + c, y + h); pdf.line(x, y + h, x, y + h - c)
    pdf.line(x + w, y + h, x + w - c, y + h); pdf.line(x + w, y + h, x + w, y + h - c)
  }

  // Récépissé
  let y = y0 + 9
  set(11, 'bold'); pdf.text('Récépissé', 5, y)
  y += 6
  y = valeurs('Compte / Payable à', [formaterIban(q.iban), ...adr(q.creancier)], 5, y, 6, 8, 3.4)
  if (q.reference) y = valeurs('Référence', [formaterReference(q.reference)], 5, y, 6, 8, 3.4)
  if (q.debiteur) valeurs('Payable par', adr(q.debiteur), 5, y, 6, 8, 3.4)
  else { set(6, 'bold'); pdf.text('Payable par (nom/adresse)', 5, y); coin(5, y + 1.5, 52, 20) }
  set(6, 'bold'); pdf.text('Monnaie', 5, y0 + 68); pdf.text('Montant', 22, y0 + 68)
  set(8); pdf.text(q.devise, 5, y0 + 72)
  if (montant) pdf.text(montant, 22, y0 + 72)
  else coin(30, y0 + 69.5, 30, 10)
  set(6, 'bold'); pdf.text('Point de dépôt', 57, y0 + 82, { align: 'right' })

  // Section paiement
  set(11, 'bold'); pdf.text('Section paiement', 67, y0 + 9)
  const qr = QRCode.create(contenuQR(q), { errorCorrectionLevel: 'M' })
  const n = qr.modules.size
  const taille = 46, xq = 67, yq = y0 + 17, m = taille / n
  pdf.setFillColor(0, 0, 0)
  for (let r = 0; r < n; r++) {
    let c = 0
    while (c < n) {
      if (!qr.modules.get(r, c)) { c++; continue }
      const debut = c
      while (c < n && qr.modules.get(r, c)) c++
      pdf.rect(xq + debut * m, yq + r * m, (c - debut) * m + 0.01, m + 0.01, 'F')
    }
  }
  // Croix suisse (7 × 7 mm) au centre
  const cx = xq + taille / 2, cy = yq + taille / 2
  pdf.setFillColor(255, 255, 255); pdf.rect(cx - 3.9, cy - 3.9, 7.8, 7.8, 'F')
  pdf.setFillColor(0, 0, 0); pdf.rect(cx - 3.5, cy - 3.5, 7, 7, 'F')
  pdf.setFillColor(255, 255, 255)
  pdf.rect(cx - 0.7, cy - 2.25, 1.4, 4.5, 'F')
  pdf.rect(cx - 2.25, cy - 0.7, 4.5, 1.4, 'F')

  set(8, 'bold'); pdf.text('Monnaie', 67, y0 + 72); pdf.text('Montant', 87, y0 + 72)
  set(10); pdf.text(q.devise, 67, y0 + 77)
  if (montant) pdf.text(montant, 87, y0 + 77)
  else coin(78, y0 + 74, 40, 15)

  y = y0 + 9
  y = valeurs('Compte / Payable à', [formaterIban(q.iban), ...adr(q.creancier)], 118, y, 8, 10, 4.2)
  if (q.reference) y = valeurs('Référence', [formaterReference(q.reference)], 118, y, 8, 10, 4.2)
  if (q.message) y = valeurs('Informations supplémentaires', [q.message], 118, y, 8, 10, 4.2)
  if (q.debiteur) valeurs('Payable par', adr(q.debiteur), 118, y, 8, 10, 4.2)
  else { set(8, 'bold'); pdf.text('Payable par (nom/adresse)', 118, y); coin(118, y + 1.5, 65, 25) }
}
