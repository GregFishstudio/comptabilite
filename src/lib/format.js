// Formats et petits utilitaires partagés.

export const r2 = (n) => Math.round(((Number(n) || 0) + Number.EPSILON) * 100) / 100
export const r05 = (n) => Math.round((Number(n) || 0) * 20) / 20

const nf = new Intl.NumberFormat('de-CH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
// 1'234.50 — format comptable suisse, apostrophe droite (compatible PDF)
export const chf = (n) => nf.format(r2(n)).replace(/[’’]/g, "'")
export const chfSigne = (n) => (n > 0 ? '+' : '') + chf(n)

export const today = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export const addDays = (iso, n) => {
  const d = new Date(iso + 'T12:00:00')
  d.setDate(d.getDate() + Number(n || 0))
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export const dateCH = (iso) => {
  if (!iso) return ''
  const [y, m, d] = iso.slice(0, 10).split('-')
  return `${d}.${m}.${y}`
}

export const uid = () =>
  (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`)

// "1'234.50", "1 234,50", "-12.3" → nombre
export const parseMontant = (s) => {
  if (typeof s === 'number') return s
  let t = String(s ?? '').trim().replace(/[\s'’ ]/g, '')
  if (!t) return 0
  if (/,\d{1,2}$/.test(t)) t = t.replace(/\./g, '').replace(',', '.')
  else t = t.replace(/,/g, '')
  const n = parseFloat(t)
  return isNaN(n) ? 0 : n
}

// "31.12.2026", "31/12/26", "2026-12-31" → ISO
export const parseDate = (s) => {
  const t = String(s ?? '').trim()
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (m) return `${m[1]}-${m[2]}-${m[3]}`
  m = t.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/)
  if (m) {
    const y = m[3].length === 2 ? '20' + m[3] : m[3]
    return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`
  }
  return ''
}

export const nettoyerNomFichier = (nom) =>
  (nom || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim() || 'Sans_nom'

export function telechargerCSV(nomFichier, lignes) {
  const csv = lignes
    .map((l) => l.map((c) => {
      const v = c == null ? '' : String(c)
      return /[;"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v
    }).join(';'))
    .join('\r\n')
  const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = nomFichier
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

// Contact → lignes d'adresse
export const nomContact = (c) => {
  if (!c) return ''
  const personne = [c.prenom, c.nom].filter(Boolean).join(' ')
  return c.societe || personne
}

export const adresseContact = (c) => {
  if (!c) return []
  const lignes = []
  const personne = [c.civilite, c.prenom, c.nom].filter(Boolean).join(' ')
  if (c.societe) {
    lignes.push(c.societe)
    if (personne) lignes.push(personne)
  } else if (personne) lignes.push(personne)
  const rue = [c.rue, c.numeroRue].filter(Boolean).join(' ')
  if (rue) lignes.push(rue)
  const loc = [c.npa, c.localite].filter(Boolean).join(' ')
  if (loc) lignes.push(c.pays && c.pays !== 'CH' ? `${c.pays}-${loc}` : loc)
  return lignes
}
