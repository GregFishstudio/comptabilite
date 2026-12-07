// Personnel : pointeuse (heures, absences, soldes) et salaires (fiches, cotisations suisses).
import { computed } from 'vue'
import { state } from '../store.js'
import { r2, r05, uid, today } from './format.js'

// ── Temps ───────────────────────────────────────────
export const TYPES_TEMPS = [
  ['travail', 'Travail'], ['vacances', 'Vacances'], ['maladie', 'Maladie'], ['accident', 'Accident'],
  ['ferie', 'Jour férié'], ['formation', 'Formation'], ['autre', 'Absence payée'],
]
export const TYPES_ABSENCE = new Set(['vacances', 'maladie', 'accident', 'ferie', 'formation', 'autre'])

export const enMinutes = (hhmm) => {
  const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})/)
  return m ? +m[1] * 60 + +m[2] : null
}
export const heureActuelle = () => {
  const d = new Date()
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
export const formatDuree = (min) => {
  const s = min < 0 ? '−' : ''
  const a = Math.abs(Math.round(min))
  return `${s}${Math.floor(a / 60)}:${String(a % 60).padStart(2, '0')}`
}

// Cible quotidienne d'un employé (lundi–vendredi), en minutes
export const cibleJour = (emp) => (state.parametres.salaires.heuresSemaine * 60 * (Number(emp?.tauxActivite) || 100) / 100) / 5

// Durée d'un pointage en minutes ; un pointage en cours compte jusqu'à maintenant
export function dureePointage(p, emp) {
  if (TYPES_ABSENCE.has(p.type)) return Math.round(cibleJour(emp) * (Number(p.jours) || 1))
  const debut = enMinutes(p.debut)
  let fin = enMinutes(p.fin)
  if (debut == null) return 0
  if (fin == null) fin = p.date === today() ? enMinutes(heureActuelle()) : debut
  if (fin < debut) fin += 24 * 60
  return Math.max(0, fin - debut - (Number(p.pause) || 0))
}

export const pointageEnCours = (employeId) => state.pointages.find((p) => p.employeId === employeId && p.type === 'travail' && p.debut && !p.fin)

export function pointer(employeId) {
  const enCours = pointageEnCours(employeId)
  if (enCours) {
    // Départ ; si l'arrivée date d'un autre jour, on clôt à minuit
    enCours.fin = enCours.date === today() ? heureActuelle() : '23:59'
    return 'depart'
  }
  state.pointages.push({ id: uid(), employeId, date: today(), debut: heureActuelle(), fin: '', pause: 0, type: 'travail', jours: 1, remarque: '' })
  return 'arrivee'
}

const jourOuvrable = (iso) => { const j = new Date(iso + 'T12:00:00').getDay(); return j >= 1 && j <= 5 }
const jours = (du, au) => {
  const res = []
  const d = new Date(du + 'T12:00:00'), fin = new Date(au + 'T12:00:00')
  while (d <= fin) { res.push(d.toISOString().slice(0, 10)); d.setDate(d.getDate() + 1) }
  return res
}

// Synthèse d'une période pour un employé
export function syntheseTemps(emp, du, au) {
  const debut = emp.entree && emp.entree > du ? emp.entree : du
  const fin = emp.sortie && emp.sortie < au ? emp.sortie : au
  const p = state.pointages.filter((x) => x.employeId === emp.id && x.date >= du && x.date <= au)
  const parType = {}
  for (const x of p) parType[x.type] = (parType[x.type] || 0) + dureePointage(x, emp)
  const travail = parType.travail || 0
  const absences = Object.entries(parType).filter(([t]) => t !== 'travail').reduce((s, [, m]) => s + m, 0)
  const cible = debut <= fin ? jours(debut, fin).filter(jourOuvrable).length * cibleJour(emp) : 0
  const joursVacances = p.filter((x) => x.type === 'vacances').reduce((s, x) => s + (Number(x.jours) || 1), 0)
  return { travail, absences, parType, cible: Math.round(cible), solde: Math.round(travail + absences - cible), joursVacances }
}

export const droitVacancesAnnuel = (emp) => (Number(emp.vacancesSemaines) || 4) * 5 * (Number(emp.tauxActivite) || 100) / 100

// ── Salaires ────────────────────────────────────────
export const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre']
export const libellePeriode = (p) => `${MOIS[+p.slice(5, 7) - 1]} ${p.slice(0, 4)}`
export const bornesPeriode = (p) => {
  const [y, m] = p.split('-').map(Number)
  return { du: `${p}-01`, au: `${p}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}` }
}
export const supplementVacances = (emp) => {
  const s = Number(emp.vacancesSemaines) || 4
  return r2(s / (52 - s) * 100) // 4 sem. → 8.33 %, 5 sem. → 10.64 %
}

// Taux figés sur la fiche à sa création (l'historique ne change pas si les paramètres évoluent)
export function tauxActuels(emp) {
  const S = state.parametres.salaires
  return {
    ...JSON.parse(JSON.stringify(S.employe)),
    employeur: JSON.parse(JSON.stringify(S.employeur)),
    aanp: emp.aanp === false ? 0 : S.employe.aanp,
    impotSource: Number(emp.impotSource) || 0,
    lppEmploye: Number(emp.lppEmploye) || 0,
    lppEmployeur: Number(emp.lppEmployeur) || 0,
    allocations: Number(emp.allocations) || 0,
  }
}

// Lignes de gains proposées pour une nouvelle fiche
export function gainsProposes(emp, periode) {
  const gains = []
  if (emp.typeSalaire === 'horaire') {
    const { du, au } = bornesPeriode(periode)
    const heures = r2(syntheseTemps(emp, du, au).parType.travail / 60 || 0)
    const base = r2(heures * (Number(emp.tauxHoraire) || 0))
    gains.push({ id: uid(), libelle: `Salaire horaire (${heures} h × ${r2(emp.tauxHoraire)})`, montant: base, soumis: true, quantite: heures, taux: Number(emp.tauxHoraire) || 0, auto: 'heures' })
    const pct = supplementVacances(emp)
    gains.push({ id: uid(), libelle: `Indemnité vacances ${pct} %`, montant: r2(base * pct / 100), soumis: true, auto: 'vacances' })
  } else {
    gains.push({ id: uid(), libelle: 'Salaire mensuel', montant: r2(emp.salaireMensuel), soumis: true })
    if (emp.treizieme === 'mensuel') gains.push({ id: uid(), libelle: '13e salaire (1/12)', montant: r2((Number(emp.salaireMensuel) || 0) / 12), soumis: true })
    if (emp.treizieme === 'decembre' && periode.endsWith('-12')) gains.push({ id: uid(), libelle: '13e salaire', montant: r2(emp.salaireMensuel), soumis: true })
  }
  return gains
}

export function creerFiche(emp, periode) {
  const { au } = bornesPeriode(periode)
  const f = {
    id: uid(), employeId: emp.id, periode, datePaiement: au > today() ? au : today(), statut: 'brouillon',
    gains: gainsProposes(emp, periode), frais: [], taux: tauxActuels(emp), remarque: '',
  }
  state.fichesSalaire.push(f)
  return f
}

/**
 * Calcule une fiche : brut, cotisations salarié, impôt source, net, charges employeur.
 */
export function calculerFiche(f) {
  const t = f.taux
  const brut = r2(f.gains.reduce((s, g) => s + (Number(g.montant) || 0), 0))
  const baseAvs = r2(f.gains.filter((g) => g.soumis !== false).reduce((s, g) => s + (Number(g.montant) || 0), 0))
  const baseAc = r2(Math.min(baseAvs, (Number(t.acPlafond) || 148200) / 12))
  const ret = (libelle, taux, base) => ({ libelle, taux, base, montant: r2(base * taux / 100) })
  const retenues = [
    ret('AVS / AI / APG', t.avs, baseAvs),
    ret('Assurance chômage (AC)', t.ac, baseAc),
  ]
  if (t.aanp) retenues.push(ret('Accidents non professionnels (AANP)', t.aanp, baseAvs))
  if (t.ijm) retenues.push(ret('Perte de gain maladie (IJM)', t.ijm, baseAvs))
  if (t.lppEmploye) retenues.push({ libelle: 'Prévoyance professionnelle (LPP)', taux: null, base: null, montant: r2(t.lppEmploye) })
  const totalSociales = r2(retenues.reduce((s, r) => s + r.montant, 0))
  const impot = t.impotSource ? ret('Impôt à la source', t.impotSource, brut) : null
  const frais = r2((f.frais || []).reduce((s, x) => s + (Number(x.montant) || 0), 0))
  const allocations = r2(t.allocations || 0)
  const net = r2(r05(brut - totalSociales - (impot?.montant || 0) + frais + allocations))
  const arrondi = r2(net - (brut - totalSociales - (impot?.montant || 0) + frais + allocations))

  const E = t.employeur
  const employeur = [
    ret('AVS / AI / APG', E.avs, baseAvs),
    ret('Assurance chômage (AC)', E.ac, baseAc),
    ret('Accidents professionnels (AAP)', E.aap, baseAvs),
    ret('Perte de gain maladie (IJM)', E.ijm, baseAvs),
    ret('Allocations familiales (CAF)', E.caf, baseAvs),
  ].filter((x) => x.taux)
  const avsTotal = r2(baseAvs * ((Number(t.avs) || 0) + (Number(E.avs) || 0)) / 100)
  if (E.fraisAdmin) employeur.push({ libelle: 'Frais d\'administration AVS', taux: E.fraisAdmin, base: avsTotal, montant: r2(avsTotal * E.fraisAdmin / 100) })
  if (t.lppEmployeur) employeur.push({ libelle: 'Prévoyance professionnelle (LPP)', taux: null, base: null, montant: r2(t.lppEmployeur) })
  const totalEmployeur = r2(employeur.reduce((s, x) => s + x.montant, 0))

  return { brut, baseAvs, baseAc, retenues, totalSociales, impot, frais, allocations, arrondi, net, employeur, totalEmployeur, coutTotal: r2(brut + totalEmployeur + frais) }
}

export const calculsFiches = computed(() => new Map(state.fichesSalaire.map((f) => [f.id, calculerFiche(f)])))

// Écritures comptables d'une fiche validée (utilisé par le journal)
export function lignesComptablesFiche(f, c) {
  const K = state.parametres.salaires.comptes
  const lppEmployeur = c.employeur.find((r) => r.libelle.includes('LPP'))?.montant || 0
  // Salaire : D brut + frais + allocations (avancées pour la caisse) / C cotisations, impôt source, net à payer.
  // L'arrondi du net à 0.05 est absorbé par les charges sociales.
  const salaire = [
    { compte: K.brut, debit: c.brut, credit: 0 },
    { compte: K.frais, debit: c.frais, credit: 0 },
    { compte: K.assurances, debit: c.allocations, credit: 0 },
    c.arrondi > 0 ? { compte: K.chargesSociales, debit: c.arrondi, credit: 0 } : { compte: K.chargesSociales, debit: 0, credit: -c.arrondi },
    { compte: K.assurances, debit: 0, credit: c.totalSociales },
    { compte: K.impotSource, debit: 0, credit: c.impot?.montant || 0 },
    { compte: K.aPayer, debit: 0, credit: c.net },
  ]
  // Charges patronales : D charges sociales / LPP — C assurances sociales
  const charges = [
    { compte: K.chargesSociales, debit: r2(c.totalEmployeur - lppEmployeur), credit: 0 },
    { compte: K.lpp, debit: lppEmployeur, credit: 0 },
    { compte: K.assurances, debit: 0, credit: c.totalEmployeur },
  ]
  return { salaire, charges }
}
