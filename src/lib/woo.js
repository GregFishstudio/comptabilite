// Intégration WooCommerce (API REST v3). Les requêtes passent par la commande Rust
// `woo_request` : DNS public et proxy Windows, pour les postes au réseau capricieux.
import { invoke } from '@tauri-apps/api/core'

async function requete(cfg, chemin, { method = 'GET', body } = {}) {
  if (!cfg.url || !cfg.consumerKey) throw new Error('Connexion WooCommerce non configurée.')
  const url = cfg.url.replace(/\/$/, '') + '/wp-json/wc/v3/' + chemin
  const res = await invoke('woo_request', {
    url,
    method,
    headers: {
      Authorization: `Basic ${btoa(`${cfg.consumerKey}:${cfg.consumerSecret}`)}`,
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Fish/1.0',
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : null,
  })
  const entetes = Object.fromEntries(Object.entries(res.headers || {}).map(([k, v]) => [k.toLowerCase(), v]))
  if (res.status < 200 || res.status >= 300) throw new Error(`Erreur HTTP ${res.status} — vérifie l'URL et les clés API.`)
  if (!(entetes['content-type'] || '').includes('application/json')) {
    throw new Error('Réponse non JSON : vérifie l\'URL de la boutique et que WooCommerce est actif.')
  }
  return { data: JSON.parse(res.body), total: +(entetes['x-wp-total'] || 0), pages: +(entetes['x-wp-totalpages'] || 1) }
}

export async function testerConnexion(cfg) {
  const r = await requete(cfg, 'products?per_page=1')
  return r.total
}

export async function chargerCommandes(cfg, { apres, avant, recherche, page = 1, parPage = 50 } = {}) {
  const q = new URLSearchParams({ per_page: String(parPage), page: String(page) })
  if (apres) q.set('after', apres)
  if (avant) q.set('before', avant)
  if (recherche) q.set('search', recherche)
  for (const s of ['completed', 'processing', 'on-hold']) q.append('status[]', s)
  return requete(cfg, `orders?${q}`)
}

// Toutes les commandes d'une période (pour la comptabilisation)
export async function toutesLesCommandes(cfg, apres, avant) {
  const res = []
  let page = 1, pages = 1
  while (page <= pages) {
    const r = await chargerCommandes(cfg, { apres, avant, page, parPage: 100 })
    res.push(...r.data)
    pages = r.pages
    page++
  }
  return res
}

export async function chargerProduits(cfg) {
  const res = []
  let page = 1, pages = 1
  while (page <= pages) {
    const r = await requete(cfg, `products?per_page=100&page=${page}&status=publish`)
    res.push(...r.data)
    pages = r.pages
    page++
  }
  return res
}

export async function majStock(cfg, id, quantite) {
  const r = await requete(cfg, `products/${id}`, { method: 'PUT', body: { stock_quantity: quantite, manage_stock: true } })
  return r.data
}

export const debutPeriode = (periode) => {
  const n = new Date()
  if (periode === 'jour') return new Date(n.getFullYear(), n.getMonth(), n.getDate())
  if (periode === 'semaine') { const d = new Date(n.getFullYear(), n.getMonth(), n.getDate()); d.setDate(d.getDate() - ((d.getDay() || 7) - 1)); return d }
  if (periode === 'mois') return new Date(n.getFullYear(), n.getMonth(), 1)
  if (periode === 'annee') return new Date(n.getFullYear(), 0, 1)
  return null
}

// Date locale ISO sans fuseau (WooCommerce interprète after/before dans le fuseau de la boutique)
export const isoLocal = (d) => {
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:00`
}

export const estEspeces = (methode) => ['especes', 'cod', 'cash', 'pos_cash'].includes(methode)
