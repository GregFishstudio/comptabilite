// Export PDF des documents : construction à partir du store, enregistrement et ouverture.
import { save } from '@tauri-apps/plugin-dialog'
import { writeFile, mkdir } from '@tauri-apps/plugin-fs'
import { invoke } from '@tauri-apps/api/core'
import { state, calculs, codesTva, contactDe, banqueParDefaut, documentsIdx } from '../store.js'
import { genererPdfDocument } from './pdf.js'
import { choisirReference, controlerQR } from './qrbill.js'
import { nomContact, nettoyerNomFichier } from './format.js'

export function parametresQR(doc) {
  const banque = banqueParDefaut()
  if (!banque || doc.type !== 'facture') return null
  const ref = doc.reference
    ? { iban: doc.typeReference === 'QRR' ? banque.qrIban : banque.iban || banque.qrIban, typeRef: doc.typeReference || 'SCOR', reference: doc.reference }
    : (() => { const r = choisirReference(banque, state.parametres.documents.referenceType, doc.numero || '0'); return { iban: r.iban, typeRef: r.type, reference: r.reference } })()
  return ref
}

export function erreursQR(doc) {
  const q = parametresQR(doc)
  if (!q) return ['Aucun compte bancaire configuré.']
  const E = state.entreprise
  return controlerQR({ ...q, creancier: { nom: E.nom, npa: E.npa, localite: E.localite } })
}

export async function construirePdf(doc) {
  const contact = contactDe(doc)
  const qr = doc.type === 'facture' && erreursQR(doc).length === 0 ? parametresQR(doc) : null
  return genererPdfDocument({
    doc,
    calc: calculs.value.get(doc.id),
    entreprise: state.entreprise,
    contact,
    banque: banqueParDefaut(),
    codesTva: codesTva.value,
    assujetti: state.parametres.tva.assujetti,
    devise: state.parametres.devise,
    factureOrigine: doc.avoirPour ? documentsIdx.value.get(doc.avoirPour)?.numero : '',
    qr,
  })
}

const SOUS_DOSSIERS = { devis: 'Devis', facture: 'Factures', avoir: 'Avoirs' }

export const nomFichierPdf = (doc) => `${doc.numero || 'Brouillon'}_${nettoyerNomFichier(nomContact(contactDe(doc)))}.pdf`

export async function enregistrerPdf(doc) {
  const pdf = await construirePdf(doc)
  const contact = contactDe(doc)
  const nomFichier = nomFichierPdf(doc)
  const cfg = state.parametres.documents
  let chemin
  if (cfg.dossierPDF) {
    const dossier = [cfg.dossierPDF, SOUS_DOSSIERS[doc.type], cfg.sousDossierClient ? nettoyerNomFichier(nomContact(contact)) : null].filter(Boolean).join('/')
    await mkdir(dossier, { recursive: true })
    chemin = `${dossier}/${nomFichier}`
  } else {
    chemin = await save({ defaultPath: nomFichier, filters: [{ name: 'PDF', extensions: ['pdf'] }] })
    if (!chemin) return null
  }
  await writeFile(chemin, new Uint8Array(pdf.output('arraybuffer')))
  await ouvrirFichier(chemin)
  return chemin
}

export async function ouvrirFichier(chemin) {
  try { await invoke('ouvrir_fichier', { chemin }) } catch (e) { console.error(e) }
}
