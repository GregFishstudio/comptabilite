// Tests de la logique comptable (sans interface) : node tests/logique.test.mjs
// Chaque scénario repart d'un état vierge.
import { JSDOM } from 'jsdom'

globalThis.DOMParser = new JSDOM('').window.DOMParser
// Environnement Tauri minimal : chemin du dossier de l'application
globalThis.window = { atob, btoa, __TAURI_INTERNALS__: { invoke: async () => 'C:/AppData/fish', transformCallback: () => 0 } }

const src = new URL('../src/', import.meta.url).href
const S = await import(src + 'store.js')
const C = await import(src + 'lib/compta.js')
const Q = await import(src + 'lib/qrbill.js')
const N = await import(src + 'lib/numbering.js')
const { lireCamt } = await import(src + 'lib/camt.js')
const K = await import(src + 'lib/controle.js')
const A = await import(src + 'lib/assistant.js')
const E = await import(src + 'lib/envoi.js')
const X = await import(src + 'lib/exercices.js')
const I = await import(src + 'lib/ia.js')
const { etatParDefaut } = await import(src + 'lib/defaults.js')

let ok = 0, ko = 0
const eq = (nom, obtenu, attendu) => {
  const p = JSON.stringify(obtenu) === JSON.stringify(attendu)
  p ? ok++ : ko++
  if (!p) console.log(`ÉCHEC ${nom}\n   obtenu  ${JSON.stringify(obtenu)}\n   attendu ${JSON.stringify(attendu)}`)
}
const equilibre = () => C.journal.value.every((e) => Math.abs(e.lignes.reduce((s, l) => s + l.debit - l.credit, 0)) < 0.001)
const scenario = (titre, f) => async () => {
  S.restaurer(etatParDefaut())
  S.state.parametres.exercice = { debut: '2026-01-01', fin: '2026-12-31' }
  await f()
  console.log(`· ${titre}`)
}

const scenarios = [
  scenario('Années précédentes : import, contrôle, mémoire, aucune écriture', async () => {
    const csv = 'Comptes 2025;;\nCompte;Libellé;Solde\n1020;Banque;12\'500.00\n1109;Ducroire;-500.00\n2000;Créanciers;-2\'000.00\n2800;Capital;-5\'000.00\n3200;Ventes;-30\'000.00\n6000;Loyer;25\'000.00\n;Total;0.00\n'
    const r = await X.lireComptesAnnuels('balance.csv', new TextEncoder().encode(csv))
    const e = r.exercices[0], t = X.totauxExercice(e)
    eq('lu sans IA, résultat ajouté au passif', [e.fin, t.actifs, t.passifs, t.resultat, t.problemes], ['2025-12-31', 12000, 12000, 5000, []])
    X.enregistrerExercice(e)
    X.enregistrerExercice(X.nouvelExercice(2025, { lignes: [{ id: 'a', section: 'produit', numero: '3200', nom: 'Ventes', montant: 31000 }, { id: 'b', section: 'charge', numero: '6000', nom: 'Loyer', montant: 26000 }] }))
    eq('résultat remplacé, bilan gardé', [S.state.exercicesAnterieurs.length, X.totauxExercice(S.state.exercicesAnterieurs[0]).actifs, X.totauxExercice(S.state.exercicesAnterieurs[0]).produits], [1, 12000, 31000])
    eq('écart signalé', X.totauxExercice(X.nouvelExercice(2024, { resultatAnnonce: 9, lignes: [{ section: 'actif', nom: 'x', montant: 10 }, { section: 'produit', nom: 'y', montant: 5 }] })).problemes.length, 2)
    S.state.ia.memoire = 'Leasing jusqu\'en 2027'
    const resume = K.resumeComptable('2026-01-01', '2026-12-31')
    eq('l\'IA s\'en souvient', [resume.includes('6000 Loyer 26\'000.00'), resume.includes('Leasing')], [true, true])
    eq('Kywe local', X.comptesPourKywe('loyer').comptes, [{ nom: '6000 Loyer', montants: { 2025: 26000 } }])
    eq('aucune écriture', C.journal.value.length, 0)
    const texte = "Bilan au 31 décembre\n2025   2024\n1020   Banque 2   48'310.45   800.00\n1109   Ducroire   -10.45   0.00\nTotal actifs   48'300.00   800.00\n2000   Créanciers   300.00   900.00\nBénéfice de l'exercice   48'000.00   -100.00\n2025   2024\n3200   Ventes   50'000.00   1'900.00\n6000   Loyer   2'000.00   2'000.00"
    const ex = X.exercicesDepuisTexte(texte)
    eq('PDF lu exactement, deux ans', ex.map((e) => [e.fin, X.totauxExercice(e).actifs, X.totauxExercice(e).resultat, X.totauxExercice(e).problemes]), [['2025-12-31', 48300, 48000, []], ['2024-12-31', 800, -100, []]])
    eq('colonne manquante : laissé à l\'IA', X.exercicesDepuisTexte(texte.replace('   0.00', '')), [])
    const faux = { montantTTC: 140000, confiance: 'haute', remarques: '', tva: [] }
    K.verifierMontants(faux, 'Total 62\'000.00')
    const juste = { montantTTC: 62000, confiance: 'haute', remarques: '', tva: [] }
    K.verifierMontants(juste, 'Total 62\'000.00')
    const four = S.creerContact({ type: 'fournisseur', societe: 'Papeterie SA' })
    S.enregistrerAchat(S.creerAchat({ contactId: four.id, date: '2026-01-05', lignes: [{ id: 'l', libelle: 'x', montant: 10, compte: '6500', codeTva: '' }] }))
    eq('compte habituel', [K.compteHabituel('papeterie sa'), K.compteHabituel('Autre')], ['6500', ''])
    eq('montant inventé repéré', [faux.confiance, juste.confiance], ['basse', 'haute'])
    eq('TVA : base HT corrigée, TTC gardée', K.corrigerBasesTva([{ taux: 8.1, base: 231.25, montant: 18.73 }, { taux: 8.1, base: 249.98, montant: 18.73 }]).map((t) => t.base), [249.98, 249.98])
  }),
  scenario('Mode confidentiel : IA locale seulement, aucun appel réseau', async () => {
    const vrai = window.__TAURI_INTERNALS__.invoke, fetchVrai = globalThis.fetch
    const appels = []; let reseau = 0
    globalThis.fetch = async () => { reseau++; throw new Error('réseau') }
    window.__TAURI_INTERNALS__.invoke = async (cmd, a) => {
      if (cmd !== 'ia_locale') return [...new TextEncoder().encode('sk-ant-fausse')]
      appels.push(a.route)
      return a.route === 'texte' ? { texte: 'TICKET 12.50' } : { json: { ok: a.corps.texte?.includes('TICKET 12.50') }, texte: 'bonjour' }
    }
    eq('document', await I.demanderJSON({ systeme: 's', schema: {}, contenu: [I.blocPiece(new Uint8Array([1]), 'application/pdf')] }), { ok: true })
    eq('discussion', await I.discuter({ systeme: 's', historique: [{ role: 'user', content: 'q' }] }), 'bonjour')
    let refus = ''; try { await I.testerCle() } catch (e) { refus = e.message }
    window.__TAURI_INTERNALS__.invoke = async (cmd) => { if (cmd === 'ia_locale') throw 'Kywe fermé'; return [] }
    let ferme = ''; try { await I.discuter({ systeme: 's', historique: [{ role: 'user', content: 'q' }] }) } catch (e) { ferme = e.message }
    // Claude choisi : l'appel part vers Anthropic, plus vers Kywe
    const avant = reseau, urls = []
    S.state.ia.confidentiel = false
    globalThis.fetch = async (u) => { urls.push(new URL(u.url || u).host); return new Response('{"type":"error","error":{"type":"authentication_error","message":"x"}}', { status: 401, headers: { 'content-type': 'application/json' } }) }
    window.__TAURI_INTERNALS__.invoke = async () => [...new TextEncoder().encode('sk-ant-fausse')]
    await I.enregistrerCle('sk-ant-fausse')
    let claude = ''; try { await I.demanderJSON({ systeme: 's', schema: {}, contenu: [{ type: 'text', text: 'q' }] }) } catch (e) { claude = e.message }
    eq('Claude utilisable', [urls, /Clé API refusée/.test(claude)], [['api.anthropic.com'], true])
    reseau = avant
    window.__TAURI_INTERNALS__.invoke = vrai; globalThis.fetch = fetchVrai
    eq('rien en ligne, même si Kywe est fermé', [appels, /bloquée/.test(refus), ferme, reseau], [['texte', 'generer', 'generer'], true, 'Kywe fermé', 0])
  }),
  scenario('Envoi par e-mail : texte, contrôles et suivi', async () => {
    const st = S.state
    st.entreprise.nom = 'Atelier Test'
    Object.assign(st.mail, { hote: 'mail.infomaniak.com', utilisateur: 'moi@exemple.ch' })
    const c = S.creerContact({ type: 'client', societe: 'Client SA' })
    const d = S.creerDocument('facture', { contactId: c.id, lignes: [S.nouvelleLigne({ libelle: 'Travail', quantite: 1, prix: 100 })] })
    const refus = async (m) => { try { await E.envoyerDocument(d, m); return 'envoyé' } catch (e) { return e.message } }
    eq('brouillon refusé', await refus({ a: 'x@y.ch', sujet: 's' }), 'Seul un document émis peut être envoyé.')
    S.emettreDocument(d)
    eq('serveur déduit', E.serveurEnvoi(), { hote: 'mail.infomaniak.com', port: 465 })
    const m = E.preparerMail(d)
    eq('texte rempli', [m.texte.includes(d.numero), m.texte.includes('CHF 100.00'), /[{}]/.test(m.texte)], [true, true, false])
    eq('adresse fausse', await refus({ ...m, a: 'client@' }), 'Adresse e-mail invalide : client@')
    const vrai = window.__TAURI_INTERNALS__.invoke
    const envois = []
    window.__TAURI_INTERNALS__.invoke = async (cmd, args) => { if (cmd === 'mail_envoyer') envois.push(args); return cmd.includes('read_text_file') ? [...new TextEncoder().encode('mdp')] : null }
    const res = await refus({ ...m, a: 'a@client.ch; b@client.ch' })
    window.__TAURI_INTERNALS__.invoke = vrai
    eq('envoyé', [res, envois.length, envois[0]?.message.a, atob(envois[0]?.message.piece || '').slice(0, 5)], ['envoyé', 1, ['a@client.ch', 'b@client.ch'], '%PDF-'])
    eq('noté', [d.envois?.length, c.email || S.contactDe(d).email, S.dupliquerDocument(d).envois], [1, 'a@client.ch', undefined])
  }),
  scenario('QR-facture et IBAN', () => {
    eq('QRR mod10', Q.mod10Recursif('21000000000313947143000901'), 7)
    eq('SCOR', Q.referenceSCOR('539007547034'), 'RF18539007547034')
    eq('QR-IBAN', [Q.ibanValide('CH4431999123000889012'), Q.estQrIban('CH4431999123000889012')], [true, true])
    eq('IBAN faux', Q.ibanValide('CH9300762011623852958'), false)
  }),

  scenario('Numérotation', () => {
    const cfg = { format: 'FAC-{AAAA}-{NNNN}', reset: 'annuel', compteurs: {} }
    eq('1', N.attribuerNumero(cfg, '2026-03-01', new Set()), 'FAC-2026-0001')
    eq('doublon évité', N.attribuerNumero(cfg, '2026-03-02', new Set(['FAC-2026-0002'])), 'FAC-2026-0003')
    eq('reset annuel', N.attribuerNumero(cfg, '2027-01-05', new Set()), 'FAC-2027-0001')
  }),

  scenario('Facture, achat, camt, rapprochement, TVA effective', () => {
    const st = S.state
    st.comptesBancaires[0].iban = 'CH9300762011623852957'
    st.comptesBancaires[0].qrIban = 'CH4431999123000889012'
    const client = S.creerContact({ societe: 'Galerie Neuchâtel', npa: '2000', localite: 'Neuchâtel' })
    const f = S.creerDocument('facture', { contactId: client.id })
    f.date = '2026-04-10'
    f.lignes = [S.nouvelleLigne({ libelle: 'Bague', prix: 1250 }), S.nouvelleLigne({ libelle: 'Diamant', quantite: 3, prix: 18.33 })]
    S.emettreDocument(f)
    const c = S.calculs.value.get(f.id)
    eq('total arrondi 0.05', [c.total, c.totalTVA], [1305, 97.78])
    eq('référence QRR', [f.typeReference, f.reference.length], ['QRR', 27])
    const four = S.creerContact({ type: 'fournisseur', societe: 'Swisscom SA' })
    const a = S.creerAchat({ contactId: four.id }); a.date = '2026-04-15'; a.reference = 'RF18539007547034'
    a.lignes[0].montant = 108.1; a.lignes[0].compte = '6510'
    S.enregistrerAchat(a)
    const xml = `<?xml version="1.0"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt><Stmt>
<Acct><Id><IBAN>CH9300762011623852957</IBAN></Id></Acct>
<Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="CHF">1191.90</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2026-04-30</Dt></Dt></Bal>
<Ntry><Amt Ccy="CHF">1305.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><BookgDt><Dt>2026-04-20</Dt></BookgDt><AcctSvcrRef>R1</AcctSvcrRef><NtryDtls><TxDtls><RmtInf><Strd><CdtrRefInf><Ref>${f.reference}</Ref></CdtrRefInf></Strd></RmtInf></TxDtls></NtryDtls></Ntry>
<Ntry><Amt Ccy="CHF">108.10</Amt><CdtDbtInd>DBIT</CdtDbtInd><BookgDt><Dt>2026-04-25</Dt></BookgDt><AcctSvcrRef>R2</AcctSvcrRef><NtryDtls><TxDtls><RmtInf><Strd><CdtrRefInf><Ref>RF18539007547034</Ref></CdtrRefInf></Strd></RmtInf></TxDtls></NtryDtls></Ntry>
<Ntry><Amt Ccy="CHF">5.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><BookgDt><Dt>2026-04-30</Dt></BookgDt><AcctSvcrRef>R3</AcctSvcrRef><AddtlNtryInf>FRAIS DE TENUE DE COMPTE</AddtlNtryInf></Ntry>
</Stmt></BkToCstmrStmt></Document>`
    const { releves } = lireCamt(xml)
    eq('camt lu', releves[0].transactions.map((t) => t.montant), [1305, -108.1, -5])
    st.regles.push({ id: 'r', texte: 'FRAIS DE TENUE', sens: 'debit', compte: '6940', codeTva: '', libelle: 'Frais' })
    eq('import', S.importerTransactions(st.comptesBancaires[0].id, releves[0].transactions, 'a.xml').ajoutees, 3)
    eq('réimport = doublons', S.importerTransactions(st.comptesBancaires[0].id, releves[0].transactions, 'a.xml').doublons, 3)
    eq('rapprochement auto', S.rapprochementAutomatique(), 3)
    eq('équilibre', equilibre(), true)
    eq('banque = relevé', C.soldeCompte('1020'), 1191.9)
    eq('débiteurs et créanciers soldés', [C.soldeCompte('1100'), C.soldeCompte('2000')], [0, 0])
    eq('bilan', C.bilan('2026-01-01', '2026-12-31').ecart, 0)
    const t = C.decompteTva('2026-04-01', '2026-06-30')
    eq('TVA 303 / 400', [t.chiffres['303'].impot, t.chiffres['400']], [97.78, 8.1])
  }),

  scenario('Passage à la TDFN en cours d\'année', () => {
    Object.assign(S.state.parametres.tva, { methode: 'tdfn', tdfnTaux1: 6.2, tdfnDepuis: '2026-07-01', periodicite: 'semestrielle' })
    const c = S.creerContact({ societe: 'Client' })
    for (const date of ['2026-05-10', '2026-08-10']) {
      const d = S.creerDocument('facture', { contactId: c.id }); d.date = date; d.arrondi = false
      d.lignes = [S.nouvelleLigne({ libelle: 'X', prix: 1081 })]; S.emettreDocument(d)
    }
    eq('S1 effectif', C.decompteTva('2026-01-01', '2026-06-30').solde, 81)
    eq('S2 TDFN 6.2 %', C.decompteTva('2026-07-01', '2026-12-31').solde, 67.02)
    eq('équilibre', equilibre(), true)
  }),

  scenario('Dossier de documents : tri, relevé PDF, relations bancaires', async () => {
    const st = S.state
    st.comptesBancaires[0].iban = 'CH9300762011623852957'
    const migros = S.creerContact({ type: 'fournisseur', societe: 'Migros Neuchâtel' })
    const client = S.creerContact({ societe: 'Galerie SA' })
    const fac = S.creerDocument('facture', { contactId: client.id }); fac.date = '2026-10-01'; fac.arrondi = false
    fac.lignes = [S.nouvelleLigne({ libelle: 'Bague', prix: 1305 })]; S.emettreDocument(fac)
    const base = { numero: null, devise: 'CHF', echeance: null, reference: null, iban: null, releve: null, remarques: '', confiance: 'haute', tva: [], moyenPaiement: 'inconnu', categorie: '', description: '' }
    const piece = (nom, x) => { const p = { id: nom, nom, chemin: `pieces/${nom}`, mime: 'application/pdf', hash: nom, ajouteLe: '2026-10-20T10:00:00Z', statut: 'analyse', extraction: { ...base, ...x }, achatId: null, erreur: '' }; st.pieces.push(p); return p }
    const ticket = piece('ticket.pdf', { typeDocument: 'ticket', action: 'comptabiliser_achat', fournisseur: 'Migros', date: '2026-10-14', montantTTC: 54.3, tva: [{ taux: 2.6, base: 54.3, montant: 1.37 }], moyenPaiement: 'carte', compte: '4200' })
    const releve = piece('releve.pdf', { typeDocument: 'releve_bancaire', action: 'importer_releve', fournisseur: 'UBS', date: '2026-10-31', montantTTC: 0, compte: '6940',
      releve: { iban: 'CH93 0076 2011 6238 5295 7', dateDebut: '2026-10-01', dateFin: '2026-10-31', soldeInitial: 0, soldeFinal: -1149.3, mouvements: [
        { date: '2026-10-16', libelle: 'Paiement carte MIGROS M-MARKET 2000', montant: -54.3 },
        { date: '2026-10-01', libelle: 'Ordre permanent loyer', montant: -2400 },
        { date: '2026-10-20', libelle: `Virement Galerie SA ${fac.numero}`, montant: 1305 },
      ] } })
    const quittance = piece('quittance.pdf', { typeDocument: 'quittance', action: 'justificatif_paiement', fournisseur: 'Migros', date: '2026-10-14', montantTTC: 54.3, compte: '4200' })
    eq('documents sûrs', [ticket, releve, quittance].map((p) => A.raisonsDeVerifier(p).length), [0, 0, 0])
    eq('relevé PDF importé', (await K.traiterPiece(releve)).ajoutees, 3)
    const achat = (await K.traiterPiece(ticket)).achat
    eq('ticket → achat 2.6 %, bon fournisseur', [achat.lignes[0].codeTva, achat.contactId === migros.id], ['VM26', true])
    eq('quittance jointe', (await K.traiterPiece(quittance)).achat?.id, achat.id)
    eq('carte + client reliés', S.rapprochementAutomatique(), 2)
    eq('il reste le loyer', st.transactions.filter((t) => t.statut === 'ouverte').map((t) => t.montant), [-2400])
    eq('camt après PDF : doublon', S.importerTransactions(st.comptesBancaires[0].id, [{ date: '2026-10-16', valeur: '2026-10-16', montant: -54.3, libelle: 'MIGROS', contrepartie: '', reference: '', refBanque: 'X' }], 'c.xml').doublons, 1)
    eq('deux cafés identiques gardés', S.importerTransactions(st.comptesBancaires[0].id, [
      { date: '2026-10-22', valeur: '2026-10-22', montant: -4.5, libelle: 'Café', contrepartie: '', reference: '', refBanque: 'c1', source: 'banque' },
      { date: '2026-10-22', valeur: '2026-10-22', montant: -4.5, libelle: 'Café', contrepartie: '', reference: '', refBanque: 'c2', source: 'banque' }], 'd.xml').ajoutees, 2)
    st.ia.propositions = [{ id: 'p', txId: st.transactions.find((t) => t.montant === -2400).id, type: 'compte', compte: '6000', codeTva: '', libelle: 'Loyer', confiance: 'haute', valide: true, retenue: true }]
    eq('proposition appliquée', A.appliquerPropositions(st.ia.propositions), 1)
    eq('banque = relevé au 31.10', C.soldeCompte('1020', '2026-10-31'), -1149.3)
    eq('contrôle banque sans écart', K.controler('2026-01-01', '2026-10-31').some((x) => /Écart banque/.test(x.titre)), false)
    eq('ticket rescanné = doublon', A.raisonsDeVerifier(piece('ticket2.jpg', { ...ticket.extraction })).some((x) => /doublon/.test(x)), true)
    eq('équilibre', equilibre(), true)
  }),

  scenario('Justificatifs manquants : détection et liaison des pièces trouvées dans les mails', async () => {
    const st = S.state
    const bq = st.comptesBancaires[0].id
    S.importerTransactions(bq, [
      { date: '2026-10-01', montant: -2400, libelle: 'Ordre permanent loyer Gérance Dupuis', refBanque: 'l' },
      { date: '2026-10-05', montant: -89, libelle: 'LSV SWISSCOM (SCHWEIZ) AG', refBanque: 's' },
      { date: '2026-10-06', montant: -12, libelle: 'Frais de tenue de compte', refBanque: 'f' },
      { date: '2026-10-07', montant: -4.5, libelle: 'Café', refBanque: 'c1' },
      { date: '2026-10-07', montant: -4.5, libelle: 'Café', refBanque: 'c2' },
      { date: '2026-10-08', montant: 500, libelle: 'Versement client', refBanque: 'v' },
    ].map((t) => ({ valeur: t.date, contrepartie: '', reference: '', ...t })), 'oct.xml')
    const tx = (ref) => st.transactions.find((t) => t.refBanque === ref)
    S.rapprocher(tx('l'), [{ type: 'compte', compte: '6000', montant: -2400 }])
    S.rapprocher(tx('f'), [{ type: 'compte', compte: '6940', montant: -12 }])
    eq('débits à justifier (frais bancaires et crédits exclus)', K.debitsSansJustificatif('2026-01-01', '2026-12-31').map((x) => [x.t.refBanque, x.manque]).sort(),
      [['c1', 'non rapproché'], ['c2', 'non rapproché'], ['l', 'sans pièce'], ['s', 'non rapproché']])
    eq('contrôle', K.controler('2026-01-01', '2026-12-31').some((x) => x.titre === '4 débit(s) bancaire(s) sans justificatif'), true)

    const M = await import(src + 'lib/mail.js')
    eq('mots de recherche', M.motsRecherche(tx('s')), ['SWISSCOM', '89.00', '89,00'])
    eq('mots de recherche (petit montant)', M.motsRecherche(tx('c1')), ['CAFE'])
    eq('facture probable', [M.ressembleFacture({ sujet: 'Votre facture de septembre', de: 'Swisscom' }), M.ressembleFacture({ sujet: 'Newsletter', de: 'info@x.ch' })], [true, false])

    const base = { numero: null, devise: 'CHF', echeance: null, reference: null, iban: null, releve: null, remarques: '', confiance: 'haute', tva: [], moyenPaiement: 'a_payer', categorie: '', description: '', typeDocument: 'facture_fournisseur', action: 'comptabiliser_achat', compte: '6000' }
    const piece = (nom, x) => { const p = { id: nom, nom, chemin: `pieces/${nom}`, mime: 'application/pdf', hash: nom, ajouteLe: '2026-10-20T10:00:00Z', statut: 'analyse', extraction: { ...base, ...x }, achatId: null, erreur: '' }; st.pieces.push(p); return p }
    const loyer = piece('loyer.pdf', { fournisseur: 'Gérance Dupuis', date: '2026-09-25', montantTTC: 2400 })
    const swisscom = piece('swisscom.pdf', { fournisseur: 'Swisscom', date: '2026-09-20', montantTTC: 89, compte: '6510', tva: [{ taux: 8.1, base: 89, montant: 6.67 }] })
    piece('cafe.pdf', { fournisseur: 'Café', date: '2026-10-07', montantTTC: 4.5, typeDocument: 'ticket', moyenPaiement: 'carte' })
    piece('vieux.pdf', { fournisseur: 'Swisscom', date: '2026-06-01', montantTTC: 89 })
    eq('pièce possible (date trop ancienne écartée)', M.piecesPossibles(tx('s')).map((p) => p.id), ['swisscom.pdf'])
    eq('liaisons sûres : loyer et Swisscom, pas les cafés ambigus', await M.lierJustificatifs(), 2)
    eq('loyer : pièce jointe au mouvement', [tx('l').justificatifId, loyer.lienTransactionId, K.statutPiece(loyer)], ['loyer.pdf', tx('l').id, 'classe'])
    const achat = st.achats.find((a) => a.pieceId === 'swisscom.pdf')
    eq('Swisscom : achat comptabilisé et rapproché', [!!achat, tx('s').statut, tx('s').allocations[0]?.id === achat?.id, K.statutPiece(swisscom)], [true, 'rapprochee', true, 'comptabilise'])
    eq('restent les deux cafés', K.debitsSansJustificatif('2026-01-01', '2026-12-31').map((x) => x.t.refBanque).sort(), ['c1', 'c2'])
    eq('équilibre', equilibre(), true)
  }),
]

for (const s of scenarios) await s()
console.log(`\n${ok} contrôle(s) OK, ${ko} échec(s)`)
process.exit(ko ? 1 : 0)
