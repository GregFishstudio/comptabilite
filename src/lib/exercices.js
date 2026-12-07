// Années précédentes : bilans et comptes de résultat bouclés, importés ou saisis.
// Ils servent de mémoire (comparaison, IA, Kywe) et ne créent AUCUNE écriture comptable.
import { state } from '../store.js'
import { compteResultat, bilan } from './compta.js'
import { ajouterPieceOctets } from './controle.js'
import { demanderJSON, blocPiece, TYPES_PIECES, modeConfidentiel, texteLocal, montantsDuTexte, montantPresent } from './ia.js'
import { uid, r2, chf, today, parseMontant } from './format.js'

export const SECTIONS = { actif: 'Actifs', passif: 'Passifs', produit: 'Produits', charge: 'Charges' }
const RESULTAT = /^(b[ée]n[ée]fice|perte|r[ée]sultat)\b.*(exercice|ann[ée]e|net|bilan|\d{4})|^(b[ée]n[ée]fice|perte|r[ée]sultat)$/i

const somme = (e, s) => r2(e.lignes.filter((l) => l.section === s).reduce((t, l) => t + (+l.montant || 0), 0))

/** Totaux et contrôles d'un exercice. Le passif contient le résultat de l'exercice, comme sur un bilan imprimé. */
export function totauxExercice(e) {
  const t = { actifs: somme(e, 'actif'), passifs: somme(e, 'passif'), produits: somme(e, 'produit'), charges: somme(e, 'charge') }
  t.resultat = r2(t.produits - t.charges)
  t.aBilan = e.lignes.some((l) => l.section === 'actif' || l.section === 'passif')
  t.aResultat = e.lignes.some((l) => l.section === 'produit' || l.section === 'charge')
  t.problemes = []
  if (t.aBilan && Math.abs(t.actifs - t.passifs) > 0.05) t.problemes.push(`Le bilan ne s'équilibre pas : actifs ${chf(t.actifs)}, passifs ${chf(t.passifs)}, écart ${chf(r2(t.actifs - t.passifs))}.`)
  if (t.aResultat && e.resultatAnnonce != null && Math.abs(t.resultat - e.resultatAnnonce) > 0.05) t.problemes.push(`Produits moins charges donne ${chf(t.resultat)}, mais le document annonce ${chf(e.resultatAnnonce)}.`)
  return t
}

// Bilan lu sans sa ligne « résultat de l'exercice » : ajoutée seulement si elle explique exactement l'écart.
function completer(e) {
  const t = totauxExercice(e)
  const ecart = r2(t.actifs - t.passifs)
  if (t.aBilan && t.aResultat && Math.abs(ecart) > 0.05 && Math.abs(ecart - t.resultat) <= 0.05 && !e.lignes.some((l) => l.section === 'passif' && RESULTAT.test(l.nom))) {
    e.lignes.push({ id: uid(), section: 'passif', numero: '', nom: 'Résultat de l\'exercice', montant: ecart })
  }
  return e
}

export const nouvelExercice = (annee = +state.parametres.exercice.debut.slice(0, 4) - 1, base = {}) => ({
  id: uid(), debut: `${annee}-01-01`, fin: `${annee}-12-31`, lignes: [], resultatAnnonce: null, source: '', note: '', ...base,
})

// ── Lecture d'un tableau (Excel, CSV) : sans IA, d'après les numéros de comptes ──
const sectionDe = (numero) => state.comptes.find((c) => c.numero === numero)?.type ?? { 1: 'actif', 2: 'passif', 3: 'produit' }[numero[0]] ?? 'charge'
export function exerciceDepuisLignes(rows) {
  const lignes = []
  for (const r of rows) {
    const i = r.findIndex((c) => /^\d{4,6}(\s|$)/.test(String(c).trim()))
    if (i < 0 || /^\d{1,2}[./]/.test(r[i])) continue
    const [, numero, reste] = String(r[i]).trim().match(/^(\d{4,6})\s*(.*)$/)
    const suite = r.slice(i + 1).map((c) => String(c ?? '').trim())
    const nom = reste || suite.find((c) => /[a-zà-ÿ]{2}/i.test(c)) || ''
    const brut = suite.find((c) => /^[-+(]?\s*(CHF\s*)?[\d'’\s.,]*\d[\d'’\s.,-]*\)?$/.test(c))
    if (!nom || brut === undefined) continue
    const montant = r2(/^\(.*\)$|-$/.test(brut) ? -Math.abs(parseMontant(brut.replace(/[()-]|CHF/g, ''))) : parseMontant(brut.replace('CHF', '')))
    if (montant) lignes.push({ id: uid(), section: sectionDe(numero), numero, nom, montant })
  }
  // Export « débit − crédit » : passifs et produits y sont négatifs → remis en positif
  for (const s of ['passif', 'produit']) {
    const l = lignes.filter((x) => x.section === s)
    if (l.reduce((t, x) => t + x.montant, 0) < 0 && l.filter((x) => x.montant < 0).length > l.length / 2) for (const x of l) x.montant = -x.montant
  }
  return lignes
}

// Texte d'un PDF (colonnes séparées par 3 espaces) avec numéros de comptes : lecture exacte, sans IA.
// Au moindre doute (colonnes sans année, montant manquant), renvoie [] et l'IA prend le relais.
export function exercicesDepuisTexte(texte) {
  const MONTANT = /^-?\s?\d{1,3}(['’ \u00a0]?\d{3})*([.,]\d{2})?-?$/
  const nombre = (c) => r2((/^-|-$/.test(c) ? -1 : 1) * parseMontant(c.replace(/-/g, '')))
  let annees = []
  const parAnnee = new Map()
  const de = (a) => parAnnee.get(a) || parAnnee.set(a, nouvelExercice(+a)).get(a)
  for (const ligne of texte.split('\n')) {
    const cellules = ligne.trim().split(/\s{3,}/)
    const ans = ligne.match(/\b20\d\d\b/g)
    if (ans && !/^\d{4}\s+[a-zà-ÿ]{3}/i.test(ligne.trim()) && cellules.every((c) => /20\d\d$/.test(c) || !/\d/.test(c))) {
      if (new Set(ans).size === ans.length) annees = ans
      continue
    }
    const m = ligne.trim().match(/^(\d{4,6})\s+(.*)$/)
    const reste = m ? m[2].split(/\s{3,}/) : cellules
    const montants = reste.slice(1)
    const resultat = !m && RESULTAT.test(reste[0])
    if (!m && !resultat) continue
    if (!montants.length) { if (m && /\d[.,]\d{2}$/.test(ligne)) return []; continue }
    if (!annees.length || montants.length !== annees.length || !montants.every((c) => MONTANT.test(c))) { if (m) return []; continue }
    montants.forEach((c, i) => {
      const n = nombre(c), e = de(annees[i])
      if (resultat) e.resultatAnnonce = /^perte/i.test(reste[0]) ? -Math.abs(n) : n
      else if (n) e.lignes.push({ id: uid(), section: sectionDe(m[1]), numero: m[1], nom: reste[0], montant: n })
    })
  }
  return [...parAnnee.values()].filter((e) => e.lignes.length).map(completer)
}

// Années des colonnes (« 2025   2024 »), sans doublon
const colonnesAnnees = (texte) => {
  const l = texte.split('\n').map((x) => x.match(/\b20\d\d\b/g) || []).find((x) => new Set(x).size > 1 && x.length <= 4)
  return l ? [...new Set(l)] : []
}

async function lireClasseur(nom, octets) {
  const XLSX = await import('xlsx')
  const csv = /\.csv$/i.test(nom)
  const wb = csv ? XLSX.read(new TextDecoder().decode(octets), { type: 'string', raw: true }) : XLSX.read(octets, { type: 'array' })
  return wb.SheetNames.flatMap((n) => XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: !csv, defval: '' }))
}

// ── Lecture d'un PDF ou d'une photo par l'IA ─────────
const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['exercices', 'remarques'],
  properties: {
    exercices: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['debut', 'fin', 'lignes', 'resultat'],
        properties: {
          debut: { type: 'string', description: 'Début de l\'exercice, AAAA-MM-JJ' },
          fin: { type: 'string', description: 'Fin de l\'exercice (date du bilan), AAAA-MM-JJ' },
          lignes: {
            type: 'array',
            items: {
              type: 'object', additionalProperties: false, required: ['section', 'numero', 'nom', 'montant'],
              properties: {
                section: { type: 'string', enum: Object.keys(SECTIONS) },
                numero: { type: 'string', description: 'Numéro de compte, vide s\'il n\'est pas imprimé' },
                nom: { type: 'string' }, montant: { type: 'number' },
              },
            },
          },
          resultat: { anyOf: [{ type: 'number' }, { type: 'null' }], description: 'Bénéfice (positif) ou perte (négatif) imprimé sur le document' },
        },
      },
    },
    remarques: { type: 'string', description: 'Points illisibles ou douteux, vide sinon' },
  },
}
const SYSTEME = `Tu es comptable suisse. Tu recopies un bilan et/ou un compte de résultat bouclé, sans rien calculer ni inventer.
- Un élément de « exercices » par année. Si le document a une colonne pour l'année précédente, fais un deuxième exercice avec cette colonne.
- « lignes » : uniquement les postes de détail. N'inclus JAMAIS les totaux, sous-totaux et titres de groupe : ils seraient comptés deux fois.
- section : actif ou passif pour le bilan ; produit ou charge pour le compte de résultat.
- montant : positif en général. Négatif seulement si le poste vient en déduction de sa section : amortissements cumulés et ducroire à l'actif, rabais accordés dans les produits, perte au passif.
- Le bénéfice ou la perte de l'exercice est une ligne du passif du bilan, jamais une charge ni un produit.
- resultat : le bénéfice ou la perte imprimé, sinon null.`

/** Lit un fichier et renvoie { exercices, remarques } à vérifier : rien n'est enregistré ici. */
export async function lireComptesAnnuels(nom, octets) {
  const ext = (nom.split('.').pop() || '').toLowerCase()
  if (['xlsx', 'xls', 'ods', 'csv'].includes(ext)) {
    const rows = await lireClasseur(nom, octets)
    const lignes = exerciceDepuisLignes(rows)
    if (!lignes.length) throw new Error('Aucun compte reconnu : le fichier doit avoir une colonne avec les numéros de comptes et une avec les montants. Sinon, importe le PDF.')
    const annee = (nom + ' ' + rows.slice(0, 8).flat().join(' ')).match(/(?:^|\D)(20\d\d)(?!\d)/)?.[1]
    return { exercices: [completer(nouvelExercice(annee ? +annee : undefined, { lignes, source: nom }))], remarques: annee ? '' : 'Année non trouvée dans le fichier : vérifie les dates.' }
  }
  const mime = TYPES_PIECES[ext]
  if (!mime) throw new Error(`${nom} : format non pris en charge (PDF, photo, Excel, CSV).`)
  const bloc = blocPiece(octets, mime)
  if (modeConfidentiel()) {
    bloc.texte = await texteLocal(bloc)
    const exacts = exercicesDepuisTexte(bloc.texte)
    if (exacts.length && exacts.every((e) => { const t = totauxExercice(e); return !t.problemes.length && (t.aBilan || e.resultatAnnonce != null) })) {
      return { exercices: exacts.map((e) => ({ ...e, source: nom })), remarques: '' }
    }
  }
  const lire = (consigne) => demanderJSON({
    systeme: SYSTEME, schema: SCHEMA, effort: 'medium', maxTokens: 16000, tache: 'lecture',
    contenu: [bloc, { type: 'text', text: consigne }],
  })
  // IA locale : une année à la fois, elle mélange sinon les colonnes
  const annees = bloc.texte ? colonnesAnnees(bloc.texte) : []
  let r
  if (annees.length > 1) {
    r = { exercices: [], remarques: '' }
    for (const a of annees) {
      const x = await lire(`Recopie uniquement la colonne ${a} : un seul exercice, avec TOUTES ses lignes de détail, d'abord le bilan puis le compte de résultat.`)
      r.exercices.push(...x.exercices.slice(0, 1).map((e) => ({ ...e, debut: e.fin.startsWith(a) ? e.debut : `${a}-01-01`, fin: e.fin.startsWith(a) ? e.fin : `${a}-12-31` })))
      r.remarques = [r.remarques, x.remarques].filter(Boolean).join('. ')
    }
  } else r = await lire('Recopie ces comptes annuels.')
  const iso = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d)
  const exercices = r.exercices.filter((e) => e.lignes.length).map((e) => {
    const fin = iso(e.fin) ? e.fin : undefined
    const annee = fin ? +fin.slice(0, 4) : undefined
    return completer(nouvelExercice(annee, {
      ...(fin ? { fin } : {}), ...(iso(e.debut) && (!fin || e.debut < fin) ? { debut: e.debut } : {}),
      lignes: e.lignes.map((l) => ({ ...l, id: uid(), montant: r2(l.montant) })), resultatAnnonce: e.resultat == null ? null : r2(e.resultat), source: nom,
    }))
  })
  if (!exercices.length) throw new Error('Aucun bilan ni compte de résultat trouvé dans ce document.')
  if (bloc.texte) {
    const m = montantsDuTexte(bloc.texte)
    const faux = exercices.flatMap((e) => e.lignes.filter((l) => l.nom !== 'Résultat de l\'exercice' && !montantPresent(m, l.montant)).map((l) => `${l.nom} ${chf(l.montant)} (${e.fin.slice(0, 4)})`))
    if (faux.length) r.remarques = [`montants introuvables dans le document : ${faux.slice(0, 8).join(', ')}`, r.remarques].filter(Boolean).join('. ')
    r.remarques = ['Lu par l\'IA locale, compare chaque ligne avec le document', r.remarques].filter(Boolean).join('. ')
  }
  return { exercices, remarques: r.remarques }
}

/** Garde le fichier d'origine avec les documents, classé (il ne sera pas comptabilisé). */
export async function garderFichier(nom, octets) {
  if (!TYPES_PIECES[(nom.split('.').pop() || '').toLowerCase()]) return null
  const p = await ajouterPieceOctets(nom, octets)
  if (p.statut === 'a_traiter') p.statut = 'classe'
  return p.id
}

const memeAnnee = (a, b) => a.fin === b.fin
export const exerciceExistant = (e) => state.exercicesAnterieurs.find((x) => x.id !== e.id && memeAnnee(x, e))

/** Enregistre un exercice vérifié. Même date de bilan : seules les parties importées (bilan / résultat) sont remplacées. */
export function enregistrerExercice(e) {
  const propre = JSON.parse(JSON.stringify(e))
  propre.lignes = propre.lignes.filter((l) => l.nom.trim() && +l.montant).map((l) => ({ ...l, montant: r2(+l.montant) }))
  const autre = exerciceExistant(propre)
  if (autre) {
    const t = totauxExercice(propre)
    const garde = autre.lignes.filter((l) => (['actif', 'passif'].includes(l.section) ? !t.aBilan : !t.aResultat))
    propre.lignes.push(...garde)
    propre.note = propre.note || autre.note
    propre.source = [...new Set([autre.source, propre.source].filter(Boolean))].join(', ')
    if (propre.resultatAnnonce == null && !t.aResultat) propre.resultatAnnonce = autre.resultatAnnonce
    completer(propre)
  }
  state.exercicesAnterieurs = [...state.exercicesAnterieurs.filter((x) => x.id !== propre.id && x !== autre), propre].sort((a, b) => (a.fin < b.fin ? 1 : -1))
  return state.exercicesAnterieurs.find((x) => x.id === propre.id)
}

// ── Comparaison sur plusieurs années ────────────────
const cleLigne = (l) => l.numero || l.nom.toLowerCase().trim()
function exerciceCourant(au) {
  const X = state.parametres.exercice
  const r = compteResultat(X.debut, au), b = bilan(X.debut, au)
  const lignes = [
    ...b.actifs.map((c) => ({ section: 'actif', ...c })), ...b.passifs.map((c) => ({ section: 'passif', ...c })),
    ...(b.resultatAnterieur ? [{ section: 'passif', numero: '', nom: 'Résultats antérieurs non clôturés', montant: b.resultatAnterieur }] : []),
    ...(b.resultatExercice ? [{ section: 'passif', numero: '', nom: 'Résultat de l\'exercice', montant: b.resultatExercice }] : []),
    ...r.produits.map((c) => ({ section: 'produit', ...c })), ...r.charges.map((c) => ({ section: 'charge', ...c })),
  ]
  return { id: 'courant', debut: X.debut, fin: X.fin, au, enCours: true, lignes, resultatAnnonce: null }
}

/** Exercice en cours puis les précédents, avec une ligne par compte. */
export function comparaison(au = today() < state.parametres.exercice.fin ? today() : state.parametres.exercice.fin) {
  const passes = state.exercicesAnterieurs.filter((e) => e.fin < state.parametres.exercice.debut)
  const exercices = [exerciceCourant(au), ...passes].map((e) => ({ ...e, annee: e.fin.slice(0, 4), totaux: totauxExercice(e) }))
  const sections = Object.entries(SECTIONS).map(([section, titre]) => {
    const lignes = new Map()
    for (const e of exercices) {
      for (const l of e.lignes.filter((x) => x.section === section)) {
        const k = cleLigne(l)
        if (!lignes.has(k)) lignes.set(k, { numero: l.numero, nom: l.nom, montants: {} })
        const m = lignes.get(k).montants
        m[e.id] = r2((m[e.id] || 0) + l.montant)
      }
    }
    return { section, titre, lignes: [...lignes.values()].sort((a, b) => (a.numero || '~').localeCompare(b.numero || '~')) }
  })
  return { exercices, sections }
}

/** Réponse à Kywe local : totaux par année, et détail des comptes cherchés. */
export function comptesPourKywe(recherche) {
  const plier = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
  const { exercices, sections } = comparaison()
  const q = plier(recherche)
  return {
    exercices: exercices.map((e) => ({ annee: e.annee, enCours: e.enCours, produits: e.totaux.produits, charges: e.totaux.charges, resultat: e.totaux.resultat, actifs: e.totaux.actifs })),
    comptes: q ? sections.flatMap((s) => s.lignes).filter((l) => plier(`${l.numero} ${l.nom}`).includes(q)).slice(0, 15)
      .map((l) => ({ nom: `${l.numero} ${l.nom}`.trim(), montants: Object.fromEntries(exercices.filter((e) => l.montants[e.id]).map((e) => [e.annee, l.montants[e.id]])) })) : [],
    note: String(state.ia.memoire || '').slice(0, 600),
  }
}
