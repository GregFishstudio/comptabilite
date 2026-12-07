// Fiche de salaire PDF (A4, vectorielle).
import { jsPDF } from 'jspdf'
import { chf, dateCH } from './format.js'
import { formaterIban } from './qrbill.js'
import { libellePeriode, formatDuree } from './personnel.js'

const NOIR = [10, 10, 12], GRIS = [110, 114, 120], TRAIT = [205, 209, 215], BLEU = [16, 40, 77]
const txt = (s) => String(s ?? '').replace(/[−–—]/g, '-').replace(/[‘’]/g, "'").replace(/[^\x0a\x20-\x7e -ÿŒœ€]/g, '')

export function genererFicheSalaire({ fiche, calc, employe: e, entreprise: E, temps }) {
  const pdf = new jsPDF({ unit: 'mm', format: 'a4', compress: true })
  const set = (t, st = 'normal', c = NOIR) => { pdf.setFont('helvetica', st); pdf.setFontSize(t); pdf.setTextColor(...c) }
  const trait = (y, x1 = 20, x2 = 195, c = TRAIT, w = 0.2) => { pdf.setDrawColor(...c); pdf.setLineWidth(w); pdf.line(x1, y, x2, y) }

  // En-tête
  set(13, 'bold', BLEU); pdf.text(txt(E.nom), 20, 20)
  set(8.5, 'normal', GRIS)
  ;[[E.rue, E.numeroRue].filter(Boolean).join(' '), [E.npa, E.localite].filter(Boolean).join(' '), E.ide].filter(Boolean)
    .forEach((l, i) => pdf.text(txt(l), 20, 25 + i * 4))

  set(10, 'bold'); pdf.text(txt(`${e.prenom} ${e.nom}`), 118, 50)
  set(10)
  ;[[e.rue, e.numeroRue].filter(Boolean).join(' '), [e.npa, e.localite].filter(Boolean).join(' ')].filter(Boolean)
    .forEach((l, i) => pdf.text(txt(l), 118, 55 + i * 4.6))

  set(17, 'bold'); pdf.text(txt(`Décompte de salaire — ${libellePeriode(fiche.periode)}`), 20, 88)
  trait(93)
  const meta = [['N° AVS', e.avs || '—'], ['Date de paiement', dateCH(fiche.datePaiement)], ['Taux d\'activité', `${e.tauxActivite || 100} %`], ['Entrée', dateCH(e.entree) || '—']]
  meta.forEach(([k, v], i) => {
    set(7, 'normal', GRIS); pdf.text(txt(k.toUpperCase()), 20 + i * 44, 98)
    set(9.5, 'bold'); pdf.text(txt(v), 20 + i * 44, 103)
  })
  trait(107)

  let y = 116
  const ligne = (lib, base, taux, montant, gras = false, couleur = NOIR) => {
    set(9.5, gras ? 'bold' : 'normal', couleur)
    pdf.text(txt(lib), 20, y)
    set(9, 'normal', GRIS)
    if (base != null) pdf.text(chf(base), 140, y, { align: 'right' })
    if (taux != null) pdf.text(`${taux} %`, 160, y, { align: 'right' })
    set(9.5, gras ? 'bold' : 'normal', couleur)
    pdf.text(montant, 195, y, { align: 'right' })
    y += 5.5
  }
  const titre = (t) => { set(7.5, 'bold', GRIS); pdf.text(t, 20, y); pdf.text('BASE', 140, y, { align: 'right' }); pdf.text('TAUX', 160, y, { align: 'right' }); pdf.text('MONTANT CHF', 195, y, { align: 'right' }); y += 2; trait(y, 20, 195, NOIR, 0.3); y += 5 }

  titre('SALAIRE')
  for (const g of fiche.gains) ligne(g.libelle + (g.soumis === false ? ' (non soumis AVS)' : ''), null, null, chf(g.montant))
  trait(y - 3.2)
  ligne('Salaire brut', null, null, chf(calc.brut), true)
  y += 3

  titre('DÉDUCTIONS')
  for (const r of calc.retenues) ligne(r.libelle, r.base, r.taux, '-' + chf(r.montant))
  if (calc.impot) ligne(calc.impot.libelle, calc.impot.base, calc.impot.taux, '-' + chf(calc.impot.montant))
  trait(y - 3.2)
  ligne('Total des déductions', null, null, '-' + chf(calc.totalSociales + (calc.impot?.montant || 0)), true)
  y += 3

  if (calc.allocations || calc.frais) {
    titre('AUTRES')
    if (calc.allocations) ligne('Allocations familiales', null, null, chf(calc.allocations))
    for (const x of fiche.frais || []) ligne(`${x.libelle} (frais)`, null, null, chf(x.montant))
    y += 2
  }
  if (calc.arrondi) ligne('Arrondi', null, null, chf(calc.arrondi))

  trait(y - 2, 110, 195, NOIR, 0.5)
  y += 4
  set(12, 'bold'); pdf.text('Salaire net', 110, y); pdf.text(`CHF ${chf(calc.net)}`, 195, y, { align: 'right' })
  y += 7
  set(9, 'normal', GRIS)
  if (e.iban) { pdf.text(txt(`Versé sur IBAN ${formaterIban(e.iban)}`), 195, y, { align: 'right' }); y += 5 }

  if (temps) {
    y += 6
    set(7.5, 'bold', GRIS); pdf.text('TEMPS DE TRAVAIL DU MOIS', 20, y); y += 2; trait(y); y += 5
    set(9)
    pdf.text(txt(`Heures travaillées ${formatDuree(temps.travail)}   ·   absences ${formatDuree(temps.absences)}   ·   heures dues ${formatDuree(temps.cible)}   ·   solde ${formatDuree(temps.solde)}`), 20, y)
    y += 6
  }
  if (fiche.remarque) {
    y += 4; set(9, 'italic', GRIS)
    const l = pdf.splitTextToSize(txt(fiche.remarque), 175); pdf.text(l, 20, y)
  }

  trait(286); set(7, 'normal', GRIS)
  pdf.text(txt(`${E.nom} · document confidentiel`), 20, 290)
  pdf.text(txt(libellePeriode(fiche.periode)), 195, 290, { align: 'right' })
  return pdf
}
