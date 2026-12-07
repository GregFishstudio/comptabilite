// QR-facture suisse (SIX Swiss Payment Standards, version 2.x — adresses structurées « S »).

export const normaliserIban = (s) => String(s || '').replace(/\s/g, '').toUpperCase()

export const formaterIban = (s) => normaliserIban(s).replace(/(.{4})/g, '$1 ').trim()

// QR-IBAN : identifiant d'institution (positions 5–9) entre 30000 et 31999
export const estQrIban = (iban) => {
  const i = normaliserIban(iban)
  if (!/^(CH|LI)\d{7}/.test(i)) return false
  const iid = parseInt(i.slice(4, 9), 10)
  return iid >= 30000 && iid <= 31999
}

export function ibanValide(iban) {
  const i = normaliserIban(iban)
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(i)) return false
  return mod97(i.slice(4) + i.slice(0, 4)) === 1
}

function mod97(s) {
  const num = s.replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55))
  let r = 0
  for (const ch of num) r = (r * 10 + Number(ch)) % 97
  return r
}

// Modulo 10 récursif (référence QR à 27 chiffres)
export function mod10Recursif(chiffres) {
  const table = [0, 9, 4, 6, 8, 2, 7, 1, 3, 5]
  let report = 0
  for (const c of chiffres) report = table[(report + Number(c)) % 10]
  return (10 - report) % 10
}

export function referenceQRR(base) {
  const digits = String(base).replace(/\D/g, '').slice(-26).padStart(26, '0')
  return digits + mod10Recursif(digits)
}

// Référence créancier ISO 11649 (RF..)
export function referenceSCOR(base) {
  const ref = String(base).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 21) || '0'
  const controle = 98 - mod97(ref + 'RF00')
  return 'RF' + String(controle).padStart(2, '0') + ref
}

export const normaliserReference = (s) => String(s || '').replace(/\s/g, '').toUpperCase()

export function formaterReference(ref) {
  const r = normaliserReference(ref)
  if (/^\d{27}$/.test(r)) return r.slice(0, 2) + ' ' + r.slice(2).replace(/(.{5})/g, '$1 ').trim()
  if (r.startsWith('RF')) return r.replace(/(.{4})/g, '$1 ').trim()
  return r
}

/**
 * Détermine IBAN + type de référence pour une facture.
 * @param banque     { iban, qrIban }
 * @param mode       auto | QRR | SCOR | NON
 */
export function choisirReference(banque, mode, numero) {
  const qrIban = normaliserIban(banque?.qrIban)
  const iban = normaliserIban(banque?.iban)
  if ((mode === 'auto' || mode === 'QRR') && qrIban && estQrIban(qrIban)) {
    return { iban: qrIban, type: 'QRR', reference: referenceQRR(numero) }
  }
  if (mode === 'NON') return { iban: iban || qrIban, type: 'NON', reference: '' }
  return { iban: iban || qrIban, type: 'SCOR', reference: referenceSCOR(numero) }
}

const coupe = (s, n) => String(s || '').replace(/[\r\n]+/g, ' ').trim().slice(0, n)

function adresseS(a) {
  return [
    'S',
    coupe(a.nom, 70),
    coupe(a.rue, 70),
    coupe(a.numeroRue, 16),
    coupe(a.npa, 16),
    coupe(a.localite, 35),
    coupe(a.pays || 'CH', 2).toUpperCase(),
  ]
}

/**
 * Contenu texte du QR code (Swiss Payments Code).
 * @param p { iban, creancier, debiteur?, montant, devise, typeRef, reference, message }
 */
export function contenuQR(p) {
  const debiteur = p.debiteur && p.debiteur.nom && p.debiteur.npa && p.debiteur.localite
    ? adresseS(p.debiteur)
    : ['', '', '', '', '', '', '']
  return [
    'SPC', '0200', '1',
    normaliserIban(p.iban),
    ...adresseS(p.creancier),
    '', '', '', '', '', '', '',
    p.montant > 0 ? Number(p.montant).toFixed(2) : '',
    p.devise || 'CHF',
    ...debiteur,
    p.typeRef || 'NON',
    normaliserReference(p.reference),
    coupe(p.message, 140),
    'EPD',
  ].join('\n')
}

// Contrôle minimal des données obligatoires avant émission d'une QR-facture
export function controlerQR(p) {
  const erreurs = []
  if (!p.iban || !ibanValide(p.iban)) erreurs.push('IBAN du compte bancaire invalide ou manquant (Paramètres › Banques).')
  if (!p.creancier.nom) erreurs.push('Nom de l\'entreprise manquant.')
  if (!p.creancier.npa || !p.creancier.localite) erreurs.push('NPA et localité de l\'entreprise manquants.')
  if (p.typeRef === 'QRR' && !estQrIban(p.iban)) erreurs.push('La référence QR exige un QR-IBAN.')
  return erreurs
}
