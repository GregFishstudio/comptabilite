// Numérotation paramétrable des documents.
// Jetons : {AAAA} année, {AA} année courte, {MM} mois, {N…} compteur (nombre de N = largeur).

export function formaterNumero(format, n, dateIso) {
  const annee = (dateIso || '').slice(0, 4) || String(new Date().getFullYear())
  const mois = (dateIso || '').slice(5, 7) || String(new Date().getMonth() + 1).padStart(2, '0')
  return String(format || '{NNNN}')
    .replace(/\{AAAA\}/g, annee)
    .replace(/\{AA\}/g, annee.slice(2))
    .replace(/\{MM\}/g, mois)
    .replace(/\{(N+)\}/g, (_, ns) => String(n).padStart(ns.length, '0'))
}

const cleCompteur = (cfg, dateIso) => (cfg.reset === 'annuel' ? (dateIso || '').slice(0, 4) : 'tous')

export function compteurActuel(cfg, dateIso) {
  return cfg.compteurs?.[cleCompteur(cfg, dateIso)] ?? 1
}

export function definirCompteur(cfg, dateIso, valeur) {
  cfg.compteurs = cfg.compteurs || {}
  cfg.compteurs[cleCompteur(cfg, dateIso)] = Math.max(1, parseInt(valeur, 10) || 1)
}

export function apercuNumero(cfg, dateIso) {
  return formaterNumero(cfg.format, compteurActuel(cfg, dateIso), dateIso)
}

// Attribue le prochain numéro libre ; `existants` sert à éviter les doublons.
export function attribuerNumero(cfg, dateIso, existants = new Set()) {
  cfg.compteurs = cfg.compteurs || {}
  const cle = cleCompteur(cfg, dateIso)
  let n = cfg.compteurs[cle] ?? 1
  let numero = formaterNumero(cfg.format, n, dateIso)
  while (existants.has(numero)) numero = formaterNumero(cfg.format, ++n, dateIso)
  cfg.compteurs[cle] = n + 1
  return numero
}
