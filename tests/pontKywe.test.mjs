// Tests du pont Kywe (outils appelés par l'app Kywe) : node tests/pontKywe.test.mjs
import { JSDOM } from 'jsdom'

globalThis.DOMParser = new JSDOM('').window.DOMParser
globalThis.window = { __TAURI_INTERNALS__: { invoke: async () => 'C:/AppData/fish', transformCallback: () => 0 } }

const src = new URL('../src/', import.meta.url).href
const S = await import(src + 'store.js')
const C = await import(src + 'lib/compta.js')
const { _test: P } = await import(src + 'lib/pontKywe.js')
const { etatParDefaut } = await import(src + 'lib/defaults.js')

let ok = 0, ko = 0
const eq = (nom, obtenu, attendu) => {
  const p = JSON.stringify(obtenu) === JSON.stringify(attendu)
  p ? ok++ : ko++
  if (!p) console.log(`ÉCHEC ${nom}\n   obtenu  ${JSON.stringify(obtenu)}\n   attendu ${JSON.stringify(attendu)}`)
}
const appel = (outil, args, source = 'local') => P.executer(outil, args, source)
const neuf = () => {
  S.restaurer(etatParDefaut())
  S.ui.pret = true
  S.ui.erreurSauvegarde = ''
  S.state.parametres.tva.prixTTC = false
}

// Devis pour un client inconnu : contact créé, brouillon sans numéro, aucune écriture
neuf()
let r = await appel('creer_document', {
  type: 'devis', client: 'Menuiserie Dubois SA', titre: 'Fenêtres',
  lignes: [{ libelle: 'Fenêtre PVC', quantite: 2, prix: 450 }, { libelle: 'Pose', quantite: 3, unite: 'h', prix: '90.00' }],
})
eq('devis ok', r.ok, true)
eq('devis brouillon', [r.resultat.type, r.resultat.statut, r.resultat.numero], ['devis', 'Brouillon', '(brouillon, sans numéro)'])
eq('devis total HT + TVA 8.1 arrondi 0.05', [r.resultat.totalHT, r.resultat.total], [1170, 1264.75])
eq('contact créé (société)', [r.resultat.contactCree?.nom, S.state.contacts.length, S.state.contacts[0].societe], ['Menuiserie Dubois SA', 1, 'Menuiserie Dubois SA'])
eq('aucune écriture comptable', C.journal.value.length, 0)
const devisId = r.resultat.id

// Même client réutilisé (casse / accents ignorés)
r = await appel('creer_document', { type: 'facture', client: 'menuiserie dubois sa', lignes: [{ libelle: 'Acompte', prix: 100 }] })
eq('contact réutilisé', [r.ok, S.state.contacts.length], [true, 1])

// Client ambigu : refus avec la liste
S.creerContact({ prenom: 'Paul', nom: 'Martin' })
S.creerContact({ prenom: 'Paul', nom: 'Martinez' })
r = await appel('creer_document', { type: 'devis', client: 'Paul Mart', lignes: [{ libelle: 'x', prix: 1 }] })
eq('ambigu refusé', [r.ok, /Plusieurs contacts/.test(r.erreur)], [false, true])

// Type interdit (pas d'avoir ni d'émission)
r = await appel('creer_document', { type: 'avoir', client: 'X', lignes: [{ libelle: 'x', prix: 1 }] })
eq('type avoir refusé', r.ok, false)
r = await appel('emettre_document', { id: devisId })
eq('pas d\'émission par Kywe', [r.ok, /inconnu/.test(r.erreur)], [false, true])

// Devis → facture brouillon, puis idempotent
r = await appel('devis_en_facture', { devis: devisId })
eq('facture issue du devis', [r.ok, r.resultat.type, r.resultat.statut, r.resultat.total], [true, 'facture', 'Brouillon', 1264.75])
const r2 = await appel('devis_en_facture', { devis: devisId })
eq('déjà transformé', [r2.resultat.id === r.resultat.id, /déjà/.test(r2.resultat.message)], [true, true])

// Code TVA inconnu → code par défaut ; non assujetti → aucun code
r = await appel('creer_document', { type: 'devis', client: 'Menuiserie Dubois SA', lignes: [{ libelle: 'x', prix: 10, code_tva: 'ZZZ' }] })
eq('code TVA par défaut', S.documentsIdx.value.get(r.resultat.id).lignes[0].codeTva, 'UN81')

// Liste et lecture
r = await appel('lister_documents', { filtre: 'brouillons' })
eq('liste brouillons (le devis converti est accepté)', [r.ok, r.resultat.nombre], [true, 3])
r = await appel('lire_document', { document: devisId })
eq('lecture lignes', r.resultat.lignes.map((l) => l.libelle), ['Fenêtre PVC', 'Pose'])

// Achat fournisseur (montants TTC), date imposée
r = await appel('creer_achat', { fournisseur: 'Swisscom', date: '2026-11-10', lignes: [{ libelle: 'Abonnement', montant_ttc: 108.1, code_tva: 'VM81' }] })
eq('achat brouillon', [r.ok, r.resultat.statut, r.resultat.total, r.resultat.tva, r.resultat.date, r.resultat.echeance], [true, 'Brouillon', 108.1, 8.1, '2026-11-10', '2026-12-10'])
eq('achat sans écriture', C.journal.value.length, 0)

// État / aperçu
r = await appel('apercu', {})
eq('aperçu', [r.ok, r.resultat.listeContacts.length > 0, r.resultat.tva.assujetti], [true, true, true])

// Mode confidentiel (par défaut) : Kywe en ligne et anciens Kywe refusés, IA locale acceptée
for (const s of ['en_ligne', '']) eq(`confidentiel refuse « ${s} »`, (await appel('apercu', {}, s)).ok, false)
eq('confidentiel accepte local', (await appel('apercu', {}, 'local')).ok, true)
S.state.ia.confidentiel = false
eq('Claude choisi : Kywe en ligne reste bloqué', (await appel('apercu', {}, 'en_ligne')).ok, false)
S.state.ia.kyweEnLigne = true
eq('en ligne autorisé, sauf les comptes', [(await appel('apercu', {}, 'en_ligne')).ok, (await appel('comptes', {}, 'en_ligne')).ok, (await appel('comptes', {}, 'local')).ok], [true, false, true])
S.state.ia.confidentiel = true

// Module désactivé, app pas prête
S.state.modules.kywe = false
r = await appel('etat', {})
eq('module désactivé', r.ok, false)
S.state.modules.kywe = true
S.ui.pret = false
r = await appel('etat', {})
eq('pas prêt', r.ok, false)

console.log(`\n${ok} réussis, ${ko} échoués`)
process.exit(ko ? 1 : 0)
