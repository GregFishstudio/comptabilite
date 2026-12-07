// Ce que l'IA sait des années précédentes et de l'entreprise, ajouté à chaque résumé comptable.
import { state } from '../store.js'
import { chf } from './format.js'

const NOMS = { actif: 'ACTIFS', passif: 'PASSIFS', produit: 'PRODUITS', charge: 'CHARGES' }

export function memoireIA({ court = false } = {}) {
  const blocs = []
  if (state.ia.memoire?.trim()) blocs.push(`À RETENIR SUR L'ENTREPRISE (écrit par le gérant) :\n${state.ia.memoire.trim()}`)
  const passes = state.exercicesAnterieurs.filter((e) => e.fin < state.parametres.exercice.debut).slice(0, court ? 3 : 10)
  for (const [i, e] of passes.entries()) {
    const total = (s) => e.lignes.filter((l) => l.section === s).reduce((t, l) => t + l.montant, 0)
    // IA locale : détail de la dernière année, totaux pour les autres
    const detail = !court || i === 0
    blocs.push([
      `COMPTES BOUCLÉS ${e.debut} – ${e.fin} : produits ${chf(total('produit'))}, charges ${chf(total('charge'))}, résultat ${chf(total('produit') - total('charge'))}, total du bilan ${chf(total('actif'))}.`,
      e.note ? `Note du gérant : ${e.note}` : '',
      ...(detail ? Object.entries(NOMS).map(([s, n]) => { const l = e.lignes.filter((x) => x.section === s); return l.length ? `${n} : ${l.map((x) => `${x.numero} ${x.nom} ${chf(x.montant)}`.trim()).join(' ; ')}` : '' }) : []),
    ].filter(Boolean).join('\n'))
  }
  return blocs.length ? `\n\n${blocs.join('\n\n')}` : ''
}
