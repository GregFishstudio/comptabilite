<script setup>
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { open } from '@tauri-apps/plugin-dialog'
import { writeFile, mkdir, remove, BaseDirectory } from '@tauri-apps/plugin-fs'
import { state, ui, toast, confirmer, naviguer, creerEcriture, rapprochementAutomatique } from '../store.js'
import { chargerCle, enregistrerCle, testerCle, discuter, MODELES, TACHES, PRESETS, coutEstime, etatLocal, ouvrirKywe } from '../lib/ia.js'
import {
  ajouterPiece, lirePiece, cheminAbsolu, statutPiece, analyserPiece, traiterPiece, doublonsPiece, TYPES_DOCUMENT, ACTIONS,
  controler, analyseIA, checklistBouclement, proposerBouclement, resumeComptable, SYSTEME_QUESTIONS, debitsSansJustificatif,
} from '../lib/controle.js'
import {
  chargerMotDePasse, enregistrerMotDePasse, mailConfigure, listerDossiers, libelleDossier, reinitialiserMail,
  chercherDansMails, lierJustificatifs, piecesPossibles, lierManuellement,
} from '../lib/mail.js'
import { serveurEnvoi, expediteur, testerEnvoi } from '../lib/envoi.js'
import { chf, dateCH, today, nettoyerNomFichier } from '../lib/format.js'
import {
  choisirDossierSource, lancerTraitement, propositionsEnAttente, appliquerPropositions, libelleProposition, raisonsDeVerifier, proposerRapprochements, analyserPieces,
} from '../lib/assistant.js'
import { ouvrirFichier } from '../lib/export.js'
import CompteSelect from '../components/CompteSelect.vue'
import Icon from '../components/Icon.vue'

const onglet = ref(ui.params.onglet || 'traitement')
const ONGLETS = [['traitement', 'Traitement automatique'], ['pieces', 'Documents'], ['controle', 'Contrôle'], ['bouclement', 'Bouclement'], ['assistant', 'Assistant'], ['reglages', 'Réglages']]
const cleClaude = ref(false)
onMounted(async () => { cleClaude.value = !!(await chargerCle()) })
// Mode confidentiel : l'IA locale de Kywe, sur ce PC. Son état est relu régulièrement (Kywe ouvert ou non).
const confidentiel = computed(() => state.ia.confidentiel !== false)
const iaLocale = ref({ pret: false, ouvert: false, modele: null, erreur: 'Recherche de Kywe…' })
const relireLocal = async () => { if (confidentiel.value) iaLocale.value = await etatLocal() }
let minuterie
onMounted(() => { relireLocal(); minuterie = setInterval(relireLocal, 10000) })
onUnmounted(() => clearInterval(minuterie))
const lancerKywe = async () => { try { await ouvrirKywe(); toast('Ouverture de Kywe…'); setTimeout(relireLocal, 5000) } catch (e) { toast(String(e?.message || e), 'erreur') } }
const choisirMode = async (local) => {
  if (local === confidentiel.value) return
  if (!local && !(await confirmer({ titre: 'Utiliser Claude ?', message: 'Les documents à lire et le résumé comptable seront envoyés à Anthropic quand tu lances une analyse ou poses une question. Tu peux revenir à l\'IA locale à tout moment.', bouton: 'Utiliser Claude' }))) return
  fil.value = [] // la discussion en cours n'est jamais transmise à l'autre IA
  state.ia.confidentiel = local
  relireLocal()
  if (!local && !cleClaude.value) { onglet.value = 'reglages'; toast('Ajoute ta clé API Anthropic pour utiliser Claude.') }
}
// Pas de changement d'IA pendant un traitement
const occupe = computed(() => traitementEnCours.value || enCours.value.size > 0 || analyseEnCours.value || propEnCours.value || reflexion.value)
const cleOk = computed(() => (confidentiel.value ? iaLocale.value.pret : cleClaude.value))

// ═══ Pièces ═════════════════════════════════════════
const ETATS = { a_traiter: 'À lire', analyse: 'À traiter', comptabilise: 'Comptabilisé', releve: 'Relevé importé', classe: 'Classé', doublon: 'Doublon', ignore: 'Ignoré' }
const CLASSE_ETAT = { a_traiter: 'tag-brouillon', analyse: 'tag-ouvert', comptabilise: 'tag-paye', releve: 'tag-paye', classe: 'tag-solde', doublon: 'tag-annule', ignore: 'tag-annule' }
const PAIEMENTS = { especes: 'Espèces', carte: 'Carte', twint: 'TWINT', virement: 'Virement', a_payer: 'À payer', inconnu: '?' }
const filtreEtat = ref('tous')
const recherche = ref('')
const tri = ref('date')
const grouper = ref(true)
const selId = ref(null)
const sel = computed(() => state.pieces.find((p) => p.id === selId.value))
const enCours = ref(new Set())
const glisser = ref(false)

const pieces = computed(() => {
  const q = recherche.value.toLowerCase()
  const l = state.pieces
    .map((p) => ({ p, etat: statutPiece(p) }))
    .filter(({ etat }) => filtreEtat.value === 'tous' || etat === filtreEtat.value)
    .filter(({ p }) => !q || [p.nom, p.extraction?.fournisseur, p.extraction?.categorie, p.extraction?.description, p.extraction?.montantTTC].join(' ').toLowerCase().includes(q))
  const cle = {
    date: (x) => x.p.extraction?.date || x.p.ajouteLe.slice(0, 10),
    montant: (x) => x.p.extraction?.montantTTC || 0,
    fournisseur: (x) => (x.p.extraction?.fournisseur || '~').toLowerCase(),
    categorie: (x) => (x.p.extraction?.categorie || '~').toLowerCase(),
  }[tri.value]
  return l.sort((a, b) => (tri.value === 'date' || tri.value === 'montant' ? (cle(b) > cle(a) ? 1 : -1) : cle(a).localeCompare(cle(b))))
})
const groupes = computed(() => {
  if (!grouper.value) return [{ titre: '', items: pieces.value }]
  const m = new Map()
  for (const x of pieces.value) {
    const d = x.p.extraction?.date
    const titre = tri.value === 'categorie' ? x.p.extraction?.categorie || 'Non classées'
      : tri.value === 'fournisseur' ? x.p.extraction?.fournisseur || 'Fournisseur inconnu'
      : d ? new Date(d + 'T12:00:00').toLocaleDateString('fr-CH', { month: 'long', year: 'numeric' }) : 'Date inconnue'
    if (!m.has(titre)) m.set(titre, [])
    m.get(titre).push(x)
  }
  return [...m].map(([titre, items]) => ({ titre, items, total: items.reduce((s, x) => s + (x.p.extraction?.montantTTC || 0), 0) }))
})
const compte = (e) => state.pieces.filter((p) => statutPiece(p) === e).length

const deposer = async (fichiers) => {
  let n = 0
  for (const f of fichiers) {
    try { await ajouterPiece(f); n++ } catch (e) { toast(e.message, 'erreur') }
  }
  if (n) toast(`${n} pièce(s) ajoutée(s).${cleOk.value ? ' Lance l\'analyse.' : ''}`)
}
const inputPieces = ref(null)
const choisirFichiers = (e) => { deposer([...e.target.files]); e.target.value = '' }
const onDrop = (e) => { glisser.value = false; deposer([...e.dataTransfer.files]) }

const analyser = async (p) => {
  enCours.value = new Set([...enCours.value, p.id])
  try { await analyserPiece(p) } catch (e) { toast(`${p.nom} : ${e.message}`, 'erreur') }
  const s = new Set(enCours.value); s.delete(p.id); enCours.value = s
}
const analyserTout = async () => {
  const l = state.pieces.filter((p) => statutPiece(p) === 'a_traiter')
  if (!l.length) return toast('Aucune pièce à analyser.')
  // 3 en parallèle : plus rapide sans saturer les limites de l'API
  const file = [...l]
  await Promise.all([0, 1, 2].map(async () => { while (file.length) await analyser(file.shift()) }))
  toast(`${l.length} pièce(s) analysée(s).`)
}

const banqueReleve = ref(state.comptesBancaires[0]?.id || '')
const appliquer = async (p) => {
  const x = p.extraction
  if (x.action === 'comptabiliser_achat') {
    const doublons = doublonsPiece(p)
    if (doublons.length && !(await confirmer({ titre: 'Doublon possible', message: 'Une pièce ou un achat du même montant existe déjà à quelques jours d\'écart :', details: doublons, bouton: 'Comptabiliser quand même' }))) return
    if ((x.devise || 'CHF') !== 'CHF' && !(await confirmer({ titre: `Pièce en ${x.devise}`, message: 'Le montant sera comptabilisé tel quel en CHF. Corrige-le d\'abord avec le montant débité en francs.', bouton: 'Comptabiliser' }))) return
  }
  try {
    const r = await traiterPiece(p, { compteBancaireId: x.action === 'importer_releve' ? banqueReleve.value : null })
    if (r.action === 'comptabiliser_achat') toast(`Comptabilisé : achat ${r.achat.numero}.`)
    else if (r.action === 'importer_releve') toast(`${r.ajoutees} mouvement(s) importé(s) dans ${r.banque.nom}${r.doublons ? `, ${r.doublons} déjà présent(s)` : ''}.`)
    else if (r.action === 'justificatif_paiement') toast(r.achat ? `Quittance jointe à l'achat ${r.achat.numero}.` : 'Aucune facture correspondante : quittance classée.')
    else toast('Document classé.')
  } catch (e) { toast(e.message, 'erreur') }
}
const comptabiliserTout = async () => {
  const l = state.pieces.filter((p) => statutPiece(p) === 'analyse' && !raisonsDeVerifier(p).length)
  if (!l.length) return toast('Aucun document sûr à traiter : les autres demandent une vérification.')
  if (!(await confirmer({ titre: `Traiter ${l.length} document(s) ?`, message: 'Seuls les documents lus avec une confiance haute, sans doublon ni point à vérifier, sont pris.', details: l.slice(0, 8).map((p) => `${ACTIONS[p.extraction.action]} — ${p.extraction.fournisseur}${p.extraction.montantTTC ? ' ' + chf(p.extraction.montantTTC) : ''}`), bouton: 'Traiter' }))) return
  for (const p of l) { try { await traiterPiece(p) } catch (e) { p.erreur = e.message } }
  toast(`${l.length} document(s) traité(s).`)
}

// ═══ Traitement automatique ═════════════════════════
const IA = state.ia
const etapes = ref([])
const traitementEnCours = ref(false)
const rapportTraitement = computed(() => IA.dernierRapport)
const choisirDossier = async () => { await choisirDossierSource() }
const lancer = async () => {
  const mailOk = mailConfigure()
  if (!IA.dossier && !mailOk && !state.pieces.some((p) => statutPiece(p) === 'a_traiter')) return toast('Choisis d\'abord le dossier de tes documents ou configure ta boîte mail.', 'erreur')
  traitementEnCours.value = true
  try {
    await lancerTraitement({
      dossier: IA.dossier, mail: mailOk && MAIL.actif, manquants: mailOk && MAIL.chercherManquants,
      auto: IA.auto, rapprochementIA: IA.rapprochementIA, revision: IA.revision,
    }, (e) => { etapes.value = e.map((x) => ({ ...x })) })
    toast('Traitement terminé.')
  } catch (e) { toast(e.message, 'erreur') }
  traitementEnCours.value = false
}
const aVerifier = computed(() => state.pieces.filter((p) => statutPiece(p) === 'analyse').map((p) => ({ p, raisons: raisonsDeVerifier(p) })).filter((x) => x.raisons.length))
const relations = computed(() => propositionsEnAttente().map((p) => ({ p, tx: state.transactions.find((t) => t.id === p.txId) })))
const sansJustificatif = computed(() => relations.value.filter(({ p }) => p.justificatifManquant))
const appliquerRetenues = async () => {
  const l = relations.value.filter(({ p }) => p.retenue && p.valide).map(({ p }) => p)
  if (!l.length) return
  if (!(await confirmer({ titre: `Valider ${l.length} relation(s) bancaire(s) ?`, message: 'Chaque mouvement est rapproché de la pièce ou du compte proposé. Un rapprochement s\'annule depuis la Banque.', details: l.slice(0, 8).map((p) => libelleProposition(p)), bouton: 'Valider' }))) return
  toast(`${appliquerPropositions(l)} mouvement(s) rapproché(s).`)
}
// ═══ Justificatifs manquants ════════════════════════
const MAIL = state.mail
const mailPret = computed(() => mailConfigure())
const manquants = computed(() => debitsSansJustificatif(state.parametres.exercice.debut, today()).map((x) => ({ ...x, possibles: piecesPossibles(x.t), recherche: MAIL.recherches[x.t.id] })))
const totalManquants = computed(() => manquants.value.reduce((s, x) => s + x.t.montant, 0))
const voirTousManquants = ref(false)
const manquantsAffiches = computed(() => (voirTousManquants.value ? manquants.value : manquants.value.slice(0, 40)))
const rechercheMail = ref('')
const chercherManquants = async (toutRelancer = false) => {
  if (toutRelancer) MAIL.recherches = {}
  traitementEnCours.value = true
  const suivi = (t) => { rechercheMail.value = t }
  try {
    const r = await chercherDansMails(suivi)
    const aLire = r.nouvelles.filter((p) => statutPiece(p) === 'a_traiter')
    if (aLire.length && cleOk.value) await analyserPieces(aLire, suivi)
    const lies = await lierJustificatifs()
    if (lies) rapprochementAutomatique()
    toast(`${r.cherches} débit(s) cherché(s), ${r.nouvelles.length} document(s) trouvé(s), ${lies} justificatif(s) relié(s).`)
  } catch (e) { toast(e.message, 'erreur') }
  rechercheMail.value = ''
  traitementEnCours.value = false
}
const relier = async (t, p) => {
  try {
    if (await lierManuellement(t, p)) { rapprochementAutomatique(); toast(`« ${p.extraction?.fournisseur || p.nom} » relié au débit du ${dateCH(t.date)}.`) }
    else toast('Ce document ne peut pas justifier ce débit (quittance sans facture ?) : traite-le depuis Documents.', 'erreur')
  } catch (e) { toast(e.message, 'erreur') }
}

const rejeter = (p) => { IA.propositions = IA.propositions.filter((x) => x.id !== p.id) }
const relancerBanqueIA = async () => {
  traitementEnCours.value = true
  try { toast(`${(await proposerRapprochements()).length} nouvelle(s) proposition(s).`) } catch (e) { toast(e.message, 'erreur') }
  traitementEnCours.value = false
}
const voirPiece = (p) => { onglet.value = 'pieces'; filtreEtat.value = 'tous'; selId.value = p.id }

const supprimerPiece = async (p) => {
  if (!(await confirmer({ titre: 'Supprimer cette pièce ?', message: `« ${p.nom} » sera supprimée du dossier de l'application.${statutPiece(p) === 'comptabilise' ? ' L\'achat créé est conservé, mais il perd sa pièce jointe.' : ''}`, bouton: 'Supprimer', danger: true }))) return
  try { await remove(p.chemin, { baseDir: BaseDirectory.AppLocalData }) } catch { /* déjà absent */ }
  state.pieces = state.pieces.filter((x) => x.id !== p.id)
  for (const a of state.achats) if (a.pieceId === p.id) a.piece = ''
  for (const t of state.transactions) if (t.justificatifId === p.id) { t.justificatifId = null; t.justificatif = '' }
  selId.value = null
}

// Aperçu
const apercu = ref('')
watch(sel, async (p) => {
  if (apercu.value) URL.revokeObjectURL(apercu.value)
  apercu.value = ''
  if (!p) return
  try { apercu.value = URL.createObjectURL(new Blob([await lirePiece(p)], { type: p.mime })) } catch { apercu.value = '' }
})
onUnmounted(() => { if (apercu.value) URL.revokeObjectURL(apercu.value) })

// Export trié : Année / Mois / Catégorie / date_fournisseur_montant.ext
const exporterTrie = async () => {
  const l = pieces.value.map((x) => x.p)
  if (!l.length) return
  const dossier = await open({ directory: true, title: 'Dossier de destination des pièces triées' })
  if (!dossier) return
  for (const p of l) {
    const x = p.extraction || {}
    const d = x.date || p.ajouteLe.slice(0, 10)
    const sous = `${dossier}/${d.slice(0, 4)}/${d.slice(5, 7)}/${nettoyerNomFichier(x.categorie || 'Non classées')}`
    await mkdir(sous, { recursive: true })
    const nom = nettoyerNomFichier(`${d}_${x.fournisseur || p.nom.replace(/\.[^.]+$/, '')}_${x.montantTTC ? chf(x.montantTTC).replace(/'/g, '') : ''}`)
    await writeFile(`${sous}/${nom}.${p.chemin.split('.').pop()}`, await lirePiece(p))
  }
  toast(`${l.length} pièce(s) exportée(s), triées par année, mois et catégorie.`)
  ouvrirFichier(dossier)
}
const ouvrirPiece = async (p) => ouvrirFichier(await cheminAbsolu(p))

// ═══ Contrôle ═══════════════════════════════════════
const EX = state.parametres.exercice
const du = ref(EX.debut)
const au = ref(today() < EX.fin ? today() : EX.fin)
const anomalies = computed(() => controler(du.value, au.value))
const rapport = ref(null)
const analyseEnCours = ref(false)
const lancerAnalyse = async () => {
  analyseEnCours.value = true
  try { rapport.value = await analyseIA(du.value, au.value) } catch (e) { toast(e.message, 'erreur') }
  analyseEnCours.value = false
}
const ICONE_GRAVITE = { erreur: 'Erreur', attention: 'À vérifier', info: 'Info' }
const aller = (lien) => lien && naviguer(lien.route, lien.params || {})

// ═══ Bouclement ═════════════════════════════════════
const checklist = computed(() => checklistBouclement(EX.debut, EX.fin))
const progression = computed(() => checklist.value.filter((c) => c.etat === 'ok').length)
const notesBouclement = ref('')
const propositions = ref(null)
const propEnCours = ref(false)
const proposer = async () => {
  propEnCours.value = true
  try { propositions.value = await proposerBouclement(EX.debut, EX.fin, notesBouclement.value) } catch (e) { toast(e.message, 'erreur') }
  propEnCours.value = false
}
const passerEcritures = async () => {
  const l = propositions.value.ecritures.filter((e) => e.retenue && e.valide)
  if (!l.length) return
  if (!(await confirmer({ titre: `Passer ${l.length} écriture(s) de bouclement ?`, message: `Elles seront enregistrées au ${dateCH(EX.fin)} comme écritures manuelles, modifiables dans le journal.`, details: l.map((e) => `${e.debit} / ${e.credit} — ${chf(e.montant)} — ${e.libelle}`), bouton: 'Passer les écritures' }))) return
  for (const e of l) creerEcriture({ date: EX.fin, libelle: e.libelle, debit: e.debit, credit: e.credit, montant: e.montant, codeTva: '' })
  propositions.value.ecritures = propositions.value.ecritures.filter((e) => !l.includes(e))
  toast(`${l.length} écriture(s) passée(s).`)
}

// ═══ Assistant ══════════════════════════════════════
const fil = ref([])
const question = ref('')
const reflexion = ref(false)
const systemeChat = ref('')
const SUGGESTIONS = ['Pourquoi mon résultat a-t-il baissé par rapport à l\'an dernier ?', 'Quelles charges ont le plus augmenté ?', 'Comment comptabiliser un leasing de véhicule ?', 'Mes comptes de TVA sont-ils cohérents ?']
const envoyer = async (texte) => {
  const q = (texte ?? question.value).trim()
  if (!q || reflexion.value) return
  // Le résumé est figé au début de la conversation : il reste en cache pour les questions suivantes
  if (!fil.value.length) systemeChat.value = `${SYSTEME_QUESTIONS}\n\n${resumeComptable(EX.debut, au.value)}`
  fil.value.push({ role: 'user', content: q })
  question.value = ''
  reflexion.value = true
  try {
    fil.value.push({ role: 'assistant', content: await discuter({ systeme: systemeChat.value, historique: fil.value.map(({ role, content }) => ({ role, content })) }) })
  } catch (e) {
    fil.value.pop()
    question.value = q
    toast(e.message, 'erreur')
  }
  reflexion.value = false
}

// ═══ Modèles et consommation ════════════════════════
const presetActif = computed(() => Object.entries(PRESETS).find(([, p]) => Object.entries(p.modeles).every(([t, m]) => IA.modeles[t] === m))?.[0] || '')
const appliquerPreset = (k) => { IA.modeles = { ...PRESETS[k].modeles } }
const coutPreset = (k) => Object.entries(PRESETS[k].modeles).reduce((s, [t, m]) => s + coutEstime(t, m) * { lecture: 60, banque: 2, revision: 1, assistant: 5 }[t], 0)
const moisCourant = new Date().toISOString().slice(0, 7)
const moisPrecedent = (() => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1); return d.toISOString().slice(0, 7) })()
const conso = (m) => IA.consommation?.[m] || { cout: 0, appels: 0, taches: {} }
const usd = (n) => (n < 0.01 && n > 0 ? '< 0.01' : n.toFixed(2)) + ' $'
const usdFin = (n) => (n < 0.001 ? n.toFixed(4) : n < 0.1 ? n.toFixed(3) : n.toFixed(2)) + ' $'

// ═══ Réglages ═══════════════════════════════════════
const cle = ref('')
const testEnCours = ref(false)
onMounted(async () => { cle.value = await chargerCle() })
const mdpMail = ref('')
const dossiersMail = ref([])
const testMail = ref(false)
onMounted(async () => { mdpMail.value = await chargerMotDePasse() })
const PRESETS_MAIL = {
  'Infomaniak': ['mail.infomaniak.com', 993], 'Gmail': ['imap.gmail.com', 993], 'Outlook / Hotmail': ['outlook.office365.com', 993],
  'Bluewin': ['imaps.bluewin.ch', 993], 'iCloud': ['imap.mail.me.com', 993], 'Hostpoint': ['imap.mail.hostpoint.ch', 993],
}
const choisirPresetMail = (k) => { [MAIL.hote, MAIL.port] = PRESETS_MAIL[k] }
const testerMail = async () => {
  await enregistrerMotDePasse(mdpMail.value)
  testMail.value = true
  try {
    dossiersMail.value = await listerDossiers()
    MAIL.dossiers = MAIL.dossiers.filter((d) => dossiersMail.value.some((x) => x.nom === d))
    if (!MAIL.dossiers.length) MAIL.dossiers = ['INBOX']
    toast(`Connexion réussie : ${dossiersMail.value.length} dossier(s).`)
  } catch (e) { toast(String(e?.message || e), 'erreur') }
  testMail.value = false
}
const testSmtp = ref(false)
const testerSmtp = async () => {
  await enregistrerMotDePasse(mdpMail.value)
  testSmtp.value = true
  try { await testerEnvoi(); toast('Envoi prêt : connexion réussie, aucun mail envoyé.') } catch (e) { toast(String(e?.message || e), 'erreur') }
  testSmtp.value = false
}
const basculerDossier = (nom) => {
  MAIL.dossiers = MAIL.dossiers.includes(nom) ? MAIL.dossiers.filter((d) => d !== nom) : [...MAIL.dossiers, nom]
}
const toutRelireMail = async () => {
  if (!(await confirmer({ titre: 'Relire toute la boîte ?', message: `Au prochain traitement, Fish reparcourt tous les mails depuis le ${dateCH(MAIL.depuis || EX.debut)}. Les documents déjà connus ne sont pas ajoutés deux fois.`, bouton: 'Relire' }))) return
  reinitialiserMail()
  toast('Les mails seront relus au prochain traitement.')
}
const oublierMail = async () => {
  if (!(await confirmer({ titre: 'Déconnecter la boîte mail ?', message: 'Le mot de passe est effacé de ce poste. Les documents déjà récupérés sont conservés.', bouton: 'Déconnecter', danger: true }))) return
  await enregistrerMotDePasse('')
  mdpMail.value = ''
  dossiersMail.value = []
  toast('Boîte mail déconnectée.')
}

const sauverCle = async () => {
  await enregistrerCle(cle.value)
  cleClaude.value = !!cle.value.trim()
  if (!cleClaude.value) return toast('Clé supprimée.')
  if (confidentiel.value) return toast('Clé enregistrée. Elle reste inutilisée en mode confidentiel.')
  testEnCours.value = true
  try { await testerCle(); toast('Clé valide, l\'IA est prête.') } catch (e) { toast(e.message, 'erreur') }
  testEnCours.value = false
}
</script>

<template>
  <div class="page page-wide">
    <div class="page-head">
      <div><h1>IA</h1><div class="sub">Pièces justificatives, contrôle de la comptabilité, bouclement et questions — {{ confidentiel ? 'IA locale, sur ce PC' : 'avec Claude, en ligne' }}</div></div>
      <div class="seg" title="IA utilisée par Fish" style="margin-left:auto; margin-right:10px">
        <button :class="{ active: confidentiel }" :disabled="occupe" @click="choisirMode(true)">Local</button>
        <button :class="{ active: !confidentiel }" :disabled="occupe" @click="choisirMode(false)">Claude</button>
      </div>
      <div class="actions" v-if="onglet === 'pieces'">
        <button class="btn" @click="exporterTrie" :disabled="!pieces.length"><Icon name="folder" :size="14" /> Exporter trié</button>
        <button class="btn" @click="comptabiliserTout" :disabled="!compte('analyse')"><Icon name="check" :size="14" /> Traiter les documents sûrs</button>
        <button class="btn btn-primary" @click="analyserTout" :disabled="!cleOk || !compte('a_traiter') || enCours.size > 0"><Icon name="bolt" :size="14" /> {{ enCours.size ? `Analyse… (${enCours.size})` : `Analyser (${compte('a_traiter')})` }}</button>
      </div>
    </div>

    <div class="tabs">
      <button v-for="[id, l] in ONGLETS" :key="id" class="tab" :class="{ active: onglet === id }" @click="onglet = id">{{ l }}</button>
    </div>

    <div v-if="confidentiel && !cleOk && onglet !== 'reglages'" class="notice" style="margin-bottom:14px">
      <strong>Mode confidentiel.</strong> {{ iaLocale.erreur }}
      <a v-if="!iaLocale.ouvert" href="#" @click.prevent="lancerKywe">Ouvrir Kywe</a> · <a href="#" @click.prevent="choisirMode(false)">Utiliser Claude à la place</a>
    </div>
    <div v-else-if="!cleOk && onglet !== 'reglages'" class="notice" style="margin-bottom:14px">
      Les contrôles automatiques et le classement des pièces fonctionnent sans clé. Pour la lecture des pièces, la révision, le bouclement et l'assistant,
      <a href="#" @click.prevent="onglet = 'reglages'">ajoute ta clé API Anthropic</a>.
    </div>

    <!-- ═══ Traitement automatique ═══ -->
    <template v-if="onglet === 'traitement'">
      <div class="grid" style="grid-template-columns: minmax(0, 1fr) 380px; align-items:start">
        <div class="panel">
          <div class="panel-head"><h2>Dossier de documents</h2></div>
          <div class="panel-body">
            <p class="hint" style="margin-bottom:12px">
              Mets tout en vrac dans un dossier de ton PC (quittances, scans, photos de tickets, factures, relevés bancaires ou de carte, courriers), sous-dossiers compris.
              Fish le parcourt, ne reprend jamais deux fois le même fichier, et ne déplace ni ne modifie tes originaux.
            </p>
            <div style="display:flex; gap:8px">
              <input type="text" :value="IA.dossier" readonly placeholder="Aucun dossier choisi" class="mono" />
              <button class="btn" @click="choisirDossier"><Icon name="folder" :size="14" /> Choisir</button>
              <button v-if="IA.dossier" class="btn btn-ghost" @click="ouvrirFichier(IA.dossier)">Ouvrir</button>
            </div>
            <div class="options">
              <label class="check" :class="{ desactive: !mailPret }"><input type="checkbox" v-model="MAIL.actif" :disabled="!mailPret" /> Récupérer les factures reçues par mail
                <span class="muted small" v-if="mailPret">({{ MAIL.utilisateur }} · {{ MAIL.dossiers.map(libelleDossier).join(', ') }}<template v-if="MAIL.dernierReleve"> · dernier passage {{ dateCH(MAIL.dernierReleve.slice(0, 10)) }}</template>)</span>
                <span class="muted small" v-else><a href="#" @click.prevent="onglet = 'reglages'">Configure ta boîte mail</a> pour que Fish y cherche tes factures (lecture seule).</span>
              </label>
              <label class="check" :class="{ desactive: !mailPret }"><input type="checkbox" v-model="MAIL.chercherManquants" :disabled="!mailPret" /> Chercher dans les mails les justificatifs manquants <span class="muted small">(pour chaque débit bancaire sans pièce : même fournisseur ou même montant, autour de la date)</span></label>
              <label class="check"><input type="checkbox" v-model="IA.auto" /> Traiter automatiquement les documents sûrs <span class="muted small">(lecture nette, sans doublon : achats comptabilisés, relevés importés, quittances jointes, courriers classés)</span></label>
              <label class="check"><input type="checkbox" v-model="IA.rapprochementIA" /> Proposer les relations bancaires restantes avec l'IA <span class="muted small">(à valider ensuite)</span></label>
              <label class="check"><input type="checkbox" v-model="IA.revision" /> Révision finale par l'expert IA</label>
            </div>
            <div class="actions" style="margin-top:14px">
              <button class="btn btn-primary btn-lancer" :disabled="!cleOk || traitementEnCours" @click="lancer"><Icon name="bolt" :size="15" /> {{ traitementEnCours ? 'Traitement en cours…' : 'Lancer le traitement' }}</button>
              <span v-if="IA.dernierScan" class="small muted">Dernier passage : {{ dateCH(IA.dernierScan.slice(0, 10)) }} {{ IA.dernierScan.slice(11, 16) }}</span>
            </div>
          </div>
        </div>

        <div class="panel" style="margin-top:0">
          <div class="panel-head"><h2>Étapes</h2></div>
          <div v-if="!etapes.length && !rapportTraitement" class="panel-body hint">Lecture du dossier → lecture des documents → tri et comptabilisation → relations bancaires → contrôles → révision.</div>
          <div v-for="e in etapes" :key="e.id" class="etape-t" :class="e.etat">
            <span class="pastille-t">{{ { fait: '✓', encours: '…', erreur: '!', saute: '–', attente: '' }[e.etat] }}</span>
            <div><div class="strong">{{ e.titre }}</div><div v-if="e.detail" class="small muted">{{ e.detail }}</div></div>
          </div>
          <div v-if="!etapes.length && rapportTraitement" class="panel-body small">
            Dernier traitement le {{ dateCH(rapportTraitement.fin?.slice(0, 10)) }} : {{ rapportTraitement.traites.achats }} achat(s), {{ rapportTraitement.traites.releves }} relevé(s), {{ rapportTraitement.rapprochesAuto }} rapprochement(s) automatique(s).
          </div>
        </div>
      </div>

      <!-- Relations bancaires proposées -->
      <div class="panel">
        <div class="panel-head">
          <h2>Relations bancaires proposées ({{ relations.length }})</h2>
          <div class="actions">
            <button class="btn btn-sm" :disabled="!cleOk || traitementEnCours" @click="relancerBanqueIA">Rechercher</button>
            <button class="btn btn-sm btn-primary" :disabled="!relations.some(({ p }) => p.retenue)" @click="appliquerRetenues">Valider la sélection</button>
          </div>
        </div>
        <table class="table" v-if="relations.length">
          <thead><tr><th class="w1"></th><th>Mouvement</th><th class="num">Montant</th><th>Relié à</th><th>Raison</th></tr></thead>
          <tbody>
            <tr v-for="{ p, tx } in relations" :key="p.id">
              <td class="w1"><input type="checkbox" v-model="p.retenue" :disabled="!p.valide" /></td>
              <td style="max-width:260px"><div class="small muted">{{ dateCH(tx.date) }}</div><div class="ellipsis">{{ tx.contrepartie || tx.libelle }}</div></td>
              <td class="num" :class="{ neg: tx.montant < 0 }">{{ chf(tx.montant) }}</td>
              <td>
                <div class="strong">{{ libelleProposition(p) }}</div>
                <span class="tag" :class="{ 'tag-paye': p.confiance === 'haute', 'tag-partiel': p.confiance === 'moyenne', 'tag-retard': p.confiance === 'basse' }">{{ p.confiance }}</span>
                <span v-if="p.justificatifManquant" class="tag tag-retard" style="margin-left:4px">justificatif manquant</span>
                <div v-if="p.probleme" class="small neg">{{ p.probleme }}</div>
              </td>
              <td class="small muted" style="max-width:300px">{{ p.raison }} <a href="#" class="small" @click.prevent="rejeter(p)">rejeter</a></td>
            </tr>
          </tbody>
        </table>
        <div v-else class="empty">Aucune proposition en attente. Les mouvements bancaires rapprochés sûrement l'ont été automatiquement.</div>
      </div>

      <!-- Justificatifs manquants -->
      <div class="panel">
        <div class="panel-head">
          <h2>Débits sans justificatif ({{ manquants.length }})<span v-if="manquants.length" class="small muted" style="font-weight:400"> · {{ chf(totalManquants) }}</span></h2>
          <div class="actions">
            <span v-if="rechercheMail" class="small muted">{{ rechercheMail }}</span>
            <button v-if="mailPret && Object.keys(MAIL.recherches).length" class="btn btn-sm btn-ghost" :disabled="traitementEnCours" @click="chercherManquants(true)">Tout rechercher à nouveau</button>
            <button class="btn btn-sm" :disabled="!mailPret || traitementEnCours || !manquants.length" :title="mailPret ? '' : 'Configure d\'abord ta boîte mail dans Réglages'" @click="chercherManquants()">Chercher dans les mails</button>
          </div>
        </div>
        <table class="table" v-if="manquants.length">
          <thead><tr><th>Débit</th><th class="num">Montant</th><th>Manque</th><th>Trouvé</th></tr></thead>
          <tbody>
            <tr v-for="{ t, manque, possibles, recherche } in manquantsAffiches" :key="t.id">
              <td style="max-width:260px"><div class="small muted">{{ dateCH(t.date) }}</div><div class="ellipsis">{{ t.contrepartie || t.libelle }}</div></td>
              <td class="num neg">{{ chf(t.montant) }}</td>
              <td class="w1"><span class="tag" :class="manque === 'non rapproché' ? 'tag-retard' : 'tag-partiel'">{{ manque }}</span></td>
              <td class="small" style="max-width:380px">
                <div v-for="p in possibles" :key="p.id" class="piste">
                  <a href="#" @click.prevent="voirPiece(p)">{{ p.extraction.fournisseur || p.nom }}</a> · {{ dateCH(p.extraction.date) }} · {{ chf(p.extraction.montantTTC) }}
                  <button class="btn btn-sm" @click="relier(t, p)">Relier</button>
                </div>
                <template v-if="!possibles.length && recherche">
                  <div v-for="(m, i) in recherche.mails" :key="i" class="ellipsis muted" :title="`${m.de} — ${m.sujet}`">
                    ✉ {{ dateCH(m.date) }} · {{ m.sujet || '(sans sujet)' }} <span v-if="!m.piecesJointes" class="tag tag-brouillon">sans pièce jointe : télécharge la facture depuis le lien du mail</span>
                  </div>
                  <div v-if="!recherche.total" class="muted">Rien dans les mails : demande la facture au fournisseur, ou cherche le ticket.</div>
                  <div v-else-if="recherche.mails.some((m) => m.piecesJointes)" class="muted">Pièce jointe récupérée mais montant différent : vérifie-la dans Documents.</div>
                </template>
                <span v-if="!possibles.length && !recherche" class="muted">{{ mailPret ? 'Pas encore cherché dans les mails.' : '' }}</span>
              </td>
            </tr>
          </tbody>
        </table>
        <div v-else class="empty">Chaque débit de l'exercice a son justificatif.</div>
        <div v-if="manquants.length > 40" class="panel-body small"><a href="#" @click.prevent="voirTousManquants = !voirTousManquants">{{ voirTousManquants ? 'Afficher moins' : `Afficher les ${manquants.length} débits` }}</a></div>
      </div>

      <!-- Documents à vérifier -->
      <div class="panel">
        <div class="panel-head"><h2>Documents à vérifier ({{ aVerifier.length }})</h2></div>
        <table class="table" v-if="aVerifier.length">
          <tbody>
            <tr v-for="{ p, raisons } in aVerifier" :key="p.id" class="click" @click="voirPiece(p)">
              <td style="max-width:0; width:40%"><div class="strong ellipsis">{{ p.extraction.fournisseur || p.nom }}</div><div class="small muted">{{ TYPES_DOCUMENT[p.extraction.typeDocument] }}</div></td>
              <td class="w1 small">{{ p.extraction.date ? dateCH(p.extraction.date) : '' }}</td>
              <td class="num">{{ p.extraction.montantTTC ? chf(p.extraction.montantTTC) : '' }}</td>
              <td class="small neg">{{ raisons.join(' · ') }}</td>
            </tr>
          </tbody>
        </table>
        <div v-else class="empty">Rien à vérifier.</div>
      </div>

      <!-- Révision -->
      <div class="panel" v-if="rapportTraitement?.revision || rapportTraitement?.anomalies?.length">
        <div class="panel-head"><h2>Avis de l'expert</h2><a href="#" class="small" @click.prevent="onglet = 'controle'">Tous les contrôles</a></div>
        <div v-if="rapportTraitement.revision" class="panel-body">{{ rapportTraitement.revision.synthese }}</div>
        <div v-for="(c, i) in rapportTraitement.revision?.constats || []" :key="i" class="constat">
          <span class="tag" :class="{ 'tag-retard': c.gravite === 'erreur', 'tag-partiel': c.gravite === 'attention' }">{{ ICONE_GRAVITE[c.gravite] }}</span>
          <div><div class="strong">{{ c.titre }}</div><div class="small">{{ c.explication }}</div><div class="small" style="color:var(--navy-700)">→ {{ c.action }}</div></div>
        </div>
        <template v-if="!rapportTraitement.revision">
          <div v-for="a in rapportTraitement.anomalies" :key="a.id" class="constat" @click="aller(a.lien)">
            <span class="tag" :class="{ 'tag-retard': a.gravite === 'erreur', 'tag-partiel': a.gravite === 'attention' }">{{ ICONE_GRAVITE[a.gravite] }}</span>
            <div><div class="strong">{{ a.titre }}</div><div class="small muted">{{ a.detail }}</div></div>
          </div>
        </template>
      </div>
    </template>

    <!-- ═══ Pièces ═══ -->
    <template v-if="onglet === 'pieces'">
      <div class="depot" :class="{ actif: glisser }" @click="inputPieces.click()" @dragover.prevent="glisser = true" @dragleave="glisser = false" @drop.prevent="onDrop">
        <Icon name="upload" :size="22" />
        <div><strong>Dépose tes tickets de caisse et factures ici</strong><div class="small muted">PDF, JPG, PNG, WEBP — plusieurs à la fois. L'IA lit fournisseur, date, montant, TVA, moyen de paiement et propose le compte.</div></div>
        <input ref="inputPieces" type="file" multiple accept=".pdf,.jpg,.jpeg,.png,.webp" style="display:none" @change="choisirFichiers" />
      </div>

      <div class="toolbar" style="margin-top:14px">
        <input v-model="recherche" type="search" placeholder="Fournisseur, catégorie, montant…" />
        <div class="seg">
          <button :class="{ active: filtreEtat === 'tous' }" @click="filtreEtat = 'tous'">Toutes {{ state.pieces.length }}</button>
          <button v-for="(l, e) in ETATS" :key="e" :class="{ active: filtreEtat === e }" @click="filtreEtat = e">{{ l }} {{ compte(e) }}</button>
        </div>
        <select v-model="tri" style="width:190px">
          <option value="date">Trier par date</option><option value="montant">Trier par montant</option>
          <option value="fournisseur">Trier par fournisseur</option><option value="categorie">Trier par catégorie</option>
        </select>
        <label class="check small"><input type="checkbox" v-model="grouper" /> Regrouper</label>
      </div>

      <div class="split" :style="sel ? '' : 'grid-template-columns:1fr'">
        <div class="panel">
          <template v-if="pieces.length">
            <template v-for="g in groupes" :key="g.titre">
              <div v-if="g.titre" class="groupe"><span style="text-transform:capitalize">{{ g.titre }}</span><span class="muted small">{{ g.items.length }} · {{ chf(g.total) }}</span></div>
              <table class="table">
                <tbody>
                  <tr v-for="{ p, etat } in g.items" :key="p.id" class="click" :class="{ sel: p.id === selId }" @click="selId = p.id">
                    <td class="w1"><Icon :name="p.mime === 'application/pdf' ? 'pdf' : 'eye'" :size="15" /></td>
                    <td style="max-width:0; width:100%">
                      <div class="ellipsis strong">{{ p.extraction?.fournisseur || p.nom }}</div>
                      <div class="ellipsis small muted">{{ p.extraction ? [p.extraction.categorie, p.extraction.description].filter(Boolean).join(' · ') : p.nom }}</div>
                      <div v-if="p.erreur" class="small neg ellipsis">{{ p.erreur }}</div>
                    </td>
                    <td class="w1 small">{{ p.extraction?.date ? dateCH(p.extraction.date) : '' }}</td>
                    <td class="w1 small muted">{{ p.extraction ? PAIEMENTS[p.extraction.moyenPaiement] : '' }}</td>
                    <td class="num strong">{{ p.extraction ? chf(p.extraction.montantTTC) : '' }}</td>
                    <td class="w1">
                      <span v-if="enCours.has(p.id)" class="tag tag-partiel">Lecture…</span>
                      <span v-else class="tag" :class="CLASSE_ETAT[etat]">{{ ETATS[etat] }}</span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </template>
          </template>
          <div v-else class="empty">{{ state.pieces.length ? 'Aucune pièce dans ce filtre.' : 'Aucune pièce pour l\'instant.' }}</div>
        </div>

        <!-- Détail d'une pièce -->
        <div v-if="sel" class="panel sticky">
          <div class="panel-head">
            <h2 class="ellipsis">{{ sel.nom }}</h2>
            <div class="actions">
              <button class="btn btn-sm btn-ghost" @click="ouvrirPiece(sel)"><Icon name="eye" :size="13" /> Ouvrir</button>
              <button class="btn btn-ghost btn-icon" @click="selId = null"><Icon name="x" :size="14" /></button>
            </div>
          </div>
          <div class="apercu">
            <iframe v-if="apercu && sel.mime === 'application/pdf'" :src="apercu"></iframe>
            <img v-else-if="apercu" :src="apercu" alt="Aperçu de la pièce" />
          </div>

          <div v-if="!sel.extraction" class="panel-body">
            <button class="btn btn-primary" :disabled="!cleOk || enCours.has(sel.id)" @click="analyser(sel)"><Icon name="bolt" :size="14" /> {{ enCours.has(sel.id) ? 'Lecture en cours…' : 'Analyser avec l\'IA' }}</button>
            <p v-if="!cleOk" class="hint" style="margin-top:8px">{{ confidentiel ? iaLocale.erreur : "Renseigne d'abord ta clé API dans Réglages." }}</p>
          </div>
          <template v-else>
            <div class="panel-body grid g2">
              <div v-if="sel.extraction.remarques || sel.extraction.confiance !== 'haute'" class="notice span2 small" :class="{ 'notice-err': sel.extraction.confiance === 'basse' }">
                Confiance {{ sel.extraction.confiance }}. {{ sel.extraction.remarques }}
              </div>
              <div v-if="doublonsPiece(sel).length" class="notice notice-err span2 small">Doublon possible : {{ doublonsPiece(sel).join(', ') }}</div>
              <div class="field"><label class="label">Type de document</label>
                <select v-model="sel.extraction.typeDocument" :disabled="statutPiece(sel) !== 'analyse'"><option v-for="(l, k) in TYPES_DOCUMENT" :key="k" :value="k">{{ l }}</option></select></div>
              <div class="field"><label class="label">Action</label>
                <select v-model="sel.extraction.action" :disabled="statutPiece(sel) !== 'analyse'"><option v-for="(l, k) in ACTIONS" :key="k" :value="k">{{ l }}</option></select></div>
              <template v-if="sel.extraction.action === 'importer_releve'">
                <div class="span2 small">
                  {{ sel.extraction.releve?.mouvements?.length || 0 }} mouvement(s) lu(s){{ sel.extraction.releve?.dateDebut ? ` du ${dateCH(sel.extraction.releve.dateDebut)} au ${dateCH(sel.extraction.releve.dateFin)}` : '' }}{{ sel.extraction.releve?.soldeFinal != null ? ` · solde final ${chf(sel.extraction.releve.soldeFinal)}` : '' }}
                </div>
                <div class="field span2" v-if="statutPiece(sel) === 'analyse'"><label class="label">Compte bancaire</label>
                  <select v-model="banqueReleve"><option v-for="b in state.comptesBancaires" :key="b.id" :value="b.id">{{ b.nom }} {{ b.iban }}</option></select></div>
              </template>
              <fieldset v-if="sel.extraction.action === 'comptabiliser_achat' || sel.extraction.action === 'justificatif_paiement'" class="span2 grid g2" :disabled="statutPiece(sel) !== 'analyse'" style="border:0; padding:0; margin:0">
                <div class="field span2"><label class="label">Fournisseur</label><input type="text" v-model="sel.extraction.fournisseur" /></div>
                <div class="field"><label class="label">Date</label><input type="date" v-model="sel.extraction.date" /></div>
                <div class="field"><label class="label">Montant TTC ({{ sel.extraction.devise }})</label><input type="number" step="0.05" v-model.number="sel.extraction.montantTTC" /></div>
                <div class="field span2"><label class="label">Libellé</label><input type="text" v-model="sel.extraction.description" /></div>
                <div class="field"><label class="label">Catégorie</label><input type="text" v-model="sel.extraction.categorie" /></div>
                <div class="field"><label class="label">Paiement</label>
                  <select v-model="sel.extraction.moyenPaiement"><option v-for="(l, k) in PAIEMENTS" :key="k" :value="k">{{ l }}</option></select></div>
                <div class="field span2"><label class="label">Compte de charge</label><CompteSelect v-model="sel.extraction.compte" :types="['charge', 'actif']" /></div>
                <div class="field span2" v-if="sel.extraction.tva.length">
                  <label class="label">TVA lue sur la pièce</label>
                  <div class="small">{{ sel.extraction.tva.map((t) => `${t.taux} % : ${chf(t.montant)} sur ${chf(t.base)}`).join(' · ') }}</div>
                </div>
              </fieldset>
              <p v-if="sel.extraction.action === 'comptabiliser_achat'" class="hint span2">
                {{ sel.extraction.moyenPaiement === 'especes' ? 'Payé comptant : la facture fournisseur sera soldée par la caisse (1000).' : 'La facture fournisseur restera ouverte jusqu\'au rapprochement avec le débit bancaire.' }}
              </p>
            </div>
          </template>
          <div class="modal-foot">
            <button class="btn btn-ghost btn-danger" @click="supprimerPiece(sel)">Supprimer</button>
            <button v-if="sel.extraction && statutPiece(sel) === 'analyse'" class="btn btn-ghost" :disabled="enCours.has(sel.id)" @click="analyser(sel)">Relire</button>
            <span class="spacer"></span>
            <button v-if="statutPiece(sel) === 'comptabilise'" class="btn" @click="naviguer('achats', { id: sel.achatId })">Voir l'achat</button>
            <button v-else-if="statutPiece(sel) === 'releve'" class="btn" @click="naviguer('banque')">Voir la banque</button>
            <button v-else-if="['classe', 'doublon', 'ignore'].includes(statutPiece(sel))" class="btn" @click="sel.statut = 'analyse'">Remettre à traiter</button>
            <template v-else-if="sel.extraction">
              <button class="btn btn-ghost" @click="sel.statut = 'ignore'">Ignorer</button>
              <button class="btn btn-primary" @click="appliquer(sel)"><Icon name="check" :size="14" /> {{ ACTIONS[sel.extraction.action] }}</button>
            </template>
          </div>
        </div>
      </div>
    </template>

    <!-- ═══ Contrôle ═══ -->
    <template v-if="onglet === 'controle'">
      <div class="toolbar">
        <input type="date" v-model="du" style="width:150px" /> <span class="muted">→</span> <input type="date" v-model="au" style="width:150px" />
        <span class="spacer"></span>
        <button class="btn btn-primary" @click="lancerAnalyse" :disabled="!cleOk || analyseEnCours"><Icon name="bolt" :size="14" /> {{ analyseEnCours ? 'Révision en cours…' : 'Révision par l\'IA' }}</button>
      </div>

      <div class="grid g2" style="align-items:start">
        <div class="panel">
          <div class="panel-head"><h2>Contrôles automatiques</h2><span class="small muted">{{ anomalies.length ? anomalies.length + ' point(s)' : 'aucun problème' }}</span></div>
          <div v-if="!anomalies.length" class="empty">Aucune incohérence détectée sur la période.</div>
          <div v-for="a in anomalies" :key="a.id" class="constat" :class="'g-' + a.gravite" @click="aller(a.lien)">
            <span class="tag" :class="{ 'tag-retard': a.gravite === 'erreur', 'tag-partiel': a.gravite === 'attention' }">{{ ICONE_GRAVITE[a.gravite] }}</span>
            <div><div class="strong">{{ a.titre }}</div><div class="small muted">{{ a.detail }}</div></div>
          </div>
        </div>

        <div class="panel" style="margin-top:0">
          <div class="panel-head"><h2>Révision par l'IA</h2></div>
          <div v-if="!rapport" class="panel-body hint">
            L'IA reçoit un résumé de la comptabilité (soldes des comptes, comparaison avec l'année précédente, plus grosses écritures, contrôles ci-contre) et l'examine comme un réviseur :
            soldes anormaux, variations, risques TVA, charges privées, écritures manquantes.
          </div>
          <template v-else>
            <div class="panel-body">{{ rapport.synthese }}</div>
            <div v-for="(c, i) in rapport.constats" :key="i" class="constat">
              <span class="tag" :class="{ 'tag-retard': c.gravite === 'erreur', 'tag-partiel': c.gravite === 'attention' }">{{ ICONE_GRAVITE[c.gravite] }}</span>
              <div>
                <div class="strong">{{ c.titre }} <span v-if="c.comptes.length" class="mono small muted">{{ c.comptes.join(', ') }}</span></div>
                <div class="small">{{ c.explication }}</div>
                <div class="small" style="color:var(--navy-700); margin-top:2px">→ {{ c.action }}</div>
              </div>
            </div>
          </template>
        </div>
      </div>
    </template>

    <!-- ═══ Bouclement ═══ -->
    <template v-if="onglet === 'bouclement'">
      <div class="grid g2" style="align-items:start">
        <div class="panel">
          <div class="panel-head"><h2>Bouclement {{ EX.debut.slice(0, 4) }}</h2><span class="small muted">{{ progression }} / {{ checklist.length }} terminés</span></div>
          <div class="barre"><div :style="{ width: (progression / checklist.length * 100) + '%' }"></div></div>
          <div v-for="(c, i) in checklist" :key="i" class="etape" :class="{ click: c.lien }" @click="aller(c.lien)">
            <span class="pastille" :class="c.etat">{{ c.etat === 'ok' ? '✓' : c.etat === 'manuel' ? '?' : '!' }}</span>
            <div><div class="strong">{{ c.titre }}</div><div v-if="c.detail" class="small muted">{{ c.detail }}</div></div>
          </div>
        </div>

        <div class="panel" style="margin-top:0">
          <div class="panel-head"><h2>Écritures de bouclement proposées par l'IA</h2></div>
          <div class="panel-body">
            <div class="field">
              <label class="label">Informations pour le bouclement (facultatif)</label>
              <textarea v-model="notesBouclement" rows="4" placeholder="ex. Inventaire au 31.12 : 18'400 CHF. Facture fiduciaire 2026 estimée à 2'500 CHF. Machine achetée le 1.3. pour 12'000 CHF."></textarea>
            </div>
            <button class="btn btn-primary" style="margin-top:10px" :disabled="!cleOk || propEnCours" @click="proposer"><Icon name="bolt" :size="14" /> {{ propEnCours ? 'Préparation…' : 'Proposer les écritures' }}</button>
          </div>
          <template v-if="propositions">
            <div class="panel-body small" style="border-top:1px solid var(--line-2)">{{ propositions.commentaire }}</div>
            <table class="table table-compact">
              <tbody>
                <tr v-for="e in propositions.ecritures" :key="e.id">
                  <td class="w1"><input type="checkbox" v-model="e.retenue" :disabled="!e.valide" /></td>
                  <td>
                    <div class="strong">{{ e.libelle }}</div>
                    <div class="small muted">{{ e.justification }}</div>
                    <div v-if="!e.valide" class="small neg">Compte inexistant ou montant invalide : à corriger dans le journal.</div>
                  </td>
                  <td class="mono small nowrap">{{ e.debit }} / {{ e.credit }}</td>
                  <td class="num"><input type="number" step="0.05" v-model.number="e.montant" style="width:100px; height:26px" /></td>
                  <td class="w1"><span class="tag" :class="{ 'tag-paye': e.certitude === 'calcul', 'tag-partiel': e.certitude === 'estimation', 'tag-retard': e.certitude === 'a_confirmer' }">{{ { calcul: 'Calcul', estimation: 'Estimation', a_confirmer: 'À confirmer' }[e.certitude] }}</span></td>
                </tr>
              </tbody>
            </table>
            <div class="modal-foot">
              <span class="small muted" style="margin-right:auto">Coche les écritures à passer au {{ dateCH(EX.fin) }}.</span>
              <button class="btn btn-primary" :disabled="!propositions.ecritures.some((e) => e.retenue && e.valide)" @click="passerEcritures">Passer les écritures cochées</button>
            </div>
          </template>
        </div>
      </div>
    </template>

    <!-- ═══ Assistant ═══ -->
    <template v-if="onglet === 'assistant'">
      <div class="panel chat">
        <div class="fil">
          <div v-if="!fil.length" class="empty">
            <p style="margin-bottom:12px">Pose une question sur ta comptabilité : l'assistant connaît tes soldes, ton résultat et la comparaison avec l'an dernier.</p>
            <div class="actions" style="justify-content:center">
              <button v-for="s in SUGGESTIONS" :key="s" class="btn btn-sm" :disabled="!cleOk" @click="envoyer(s)">{{ s }}</button>
            </div>
          </div>
          <div v-for="(m, i) in fil" :key="i" class="bulle" :class="m.role">{{ m.content }}</div>
          <div v-if="reflexion" class="bulle assistant muted">Réflexion…</div>
        </div>
        <div class="saisie-chat">
          <textarea v-model="question" rows="2" :disabled="!cleOk" placeholder="Ta question… (Entrée pour envoyer, Maj+Entrée pour un saut de ligne)" @keydown.enter.exact.prevent="envoyer()"></textarea>
          <button class="btn btn-primary" :disabled="!cleOk || reflexion || !question.trim()" @click="envoyer()">Envoyer</button>
          <button v-if="fil.length" class="btn btn-ghost" @click="fil = []">Nouvelle conversation</button>
        </div>
      </div>
    </template>

    <!-- ═══ Réglages ═══ -->
    <template v-if="onglet === 'reglages'">
      <div class="panel" style="max-width:760px">
        <div class="panel-head"><h2>Confidentialité</h2><span class="tag" :class="confidentiel ? 'tag-paye' : 'tag-ouvert'">{{ confidentiel ? 'Confidentiel' : 'En ligne' }}</span></div>
        <div class="panel-body">
          <label class="check"><input type="radio" :checked="confidentiel" :disabled="occupe" @click.prevent="choisirMode(true)" /> <strong>Mode confidentiel : IA locale de Kywe</strong></label>
          <p class="hint" style="margin:4px 0 10px 22px">Tout est calculé sur ce PC, même sans réseau. Rien n'est envoyé à Claude, et Kywe en ligne n'a pas accès à Fish. Plus lent et moins précis que Claude : relis bien les propositions.</p>
          <label class="check"><input type="radio" :checked="!confidentiel" :disabled="occupe" @click.prevent="choisirMode(false)" /> <strong>IA en ligne : Claude</strong></label>
          <p class="hint" style="margin:4px 0 0 22px">Plus précis. Les documents et le résumé comptable sont envoyés à Anthropic quand tu t'en sers.</p>
          <label v-if="!confidentiel" class="check" style="margin:10px 0 0 22px"><input type="checkbox" v-model="state.ia.kyweEnLigne" /> Autoriser aussi Kywe en ligne <span class="muted small">(il reçoit tes contacts et factures récentes à chaque message)</span></label>
          <template v-if="confidentiel">
            <hr class="sep" />
            <div style="display:flex; gap:10px; align-items:center">
              <span class="tag" :class="iaLocale.pret ? 'tag-paye' : 'tag-brouillon'">{{ iaLocale.pret ? 'IA locale prête' : 'Pas prête' }}</span>
              <span class="small">{{ iaLocale.pret ? iaLocale.modele : iaLocale.erreur }}</span>
              <button v-if="!iaLocale.ouvert" class="btn btn-sm" @click="lancerKywe">Ouvrir Kywe</button>
            </div>
          </template>
          <p class="hint" style="margin-top:10px">Ce réglage ne concerne que l'IA. La boîte mail, l'envoi de factures, Bexio, WooCommerce et les cours des métaux utilisent toujours internet quand tu t'en sers.</p>
        </div>
      </div>

      <div class="panel" style="max-width:760px">
        <div class="panel-head"><h2>Clé API Anthropic</h2><span class="tag" :class="cleClaude ? 'tag-paye' : 'tag-brouillon'">{{ confidentiel ? 'Inutilisée (mode confidentiel)' : cleClaude ? 'Configurée' : 'Non configurée' }}</span></div>
        <div class="panel-body">
          <div style="display:flex; gap:8px">
            <input type="password" v-model.trim="cle" placeholder="sk-ant-…" autocomplete="off" class="mono" />
            <button class="btn btn-primary" :disabled="testEnCours" @click="sauverCle">{{ testEnCours ? 'Vérification…' : 'Enregistrer' }}</button>
          </div>
          <p class="hint" style="margin-top:10px">
            Crée une clé sur console.anthropic.com (Settings › API Keys). L'utilisation est facturée par Anthropic selon la consommation ; la lecture d'un ticket coûte en général quelques centimes.
            La clé est enregistrée sur ce poste dans un fichier séparé, jamais dans les sauvegardes ni les exports.
          </p>
          <hr class="sep" />
          <p class="hint">
            En mode IA en ligne, les pièces et le résumé comptable sont envoyés à l'API d'Anthropic pour l'analyse ;
            les données ne quittent ton poste qu'au moment où tu lances une analyse ou poses une question.
            L'IA propose, tu valides : rien n'est comptabilisé sans ton accord.
          </p>
        </div>
      </div>

      <div class="panel" style="max-width:760px">
        <div class="panel-head"><h2>Boîte mail</h2><span class="tag" :class="mailPret && mdpMail ? 'tag-paye' : 'tag-brouillon'">{{ mailPret && mdpMail ? 'Configurée' : 'Non configurée' }}</span></div>
        <div class="panel-body">
          <div class="presets-mail">
            <span class="small muted">Serveur courant :</span>
            <button v-for="(v, k) in PRESETS_MAIL" :key="k" class="btn btn-sm btn-ghost" @click="choisirPresetMail(k)">{{ k }}</button>
          </div>
          <div class="grille-mail">
            <label>Serveur IMAP<input type="text" v-model.trim="MAIL.hote" placeholder="mail.exemple.ch" class="mono" /></label>
            <label>Port<input type="number" v-model.number="MAIL.port" placeholder="993" /></label>
            <label>Identifiant (adresse e-mail)<input type="text" v-model.trim="MAIL.utilisateur" autocomplete="off" /></label>
            <label>Mot de passe<input type="password" v-model="mdpMail" autocomplete="off" /></label>
          </div>
          <div class="actions" style="margin-top:12px">
            <button class="btn btn-primary" :disabled="testMail || !MAIL.hote || !MAIL.utilisateur || !mdpMail" @click="testerMail">{{ testMail ? 'Connexion…' : 'Enregistrer et tester' }}</button>
            <button v-if="mdpMail" class="btn btn-ghost" @click="oublierMail">Déconnecter</button>
          </div>

          <template v-if="dossiersMail.length || MAIL.dossiers.length">
            <hr class="sep" />
            <div class="strong" style="margin-bottom:6px">Dossiers où chercher</div>
            <div v-if="dossiersMail.length" class="dossiers-mail">
              <label v-for="d in dossiersMail" :key="d.nom" class="check"><input type="checkbox" :checked="MAIL.dossiers.includes(d.nom)" @change="basculerDossier(d.nom)" /> {{ d.libelle }}</label>
            </div>
            <div v-else class="small muted">{{ MAIL.dossiers.map(libelleDossier).join(', ') }} — « Enregistrer et tester » pour choisir d'autres dossiers.</div>
            <p class="hint" style="margin-top:6px">Coche la boîte de réception et les dossiers où tu ranges tes factures. Avec Gmail, « Tous les messages » couvre tout.</p>
            <div class="grille-mail" style="margin-top:10px">
              <label>Mails reçus depuis le<input type="date" v-model="MAIL.depuis" :placeholder="EX.debut" /></label>
              <div></div>
            </div>
            <label class="check" style="margin-top:10px"><input type="checkbox" v-model="MAIL.toutesPiecesJointes" /> Prendre toutes les pièces jointes PDF et images <span class="muted small">(sinon seulement les mails dont le sujet ou l'expéditeur évoque une facture, un reçu, une commande…)</span></label>
            <div class="actions" style="margin-top:10px"><button class="btn btn-sm btn-ghost" @click="toutRelireMail">Tout relire au prochain traitement</button></div>
          </template>

          <hr class="sep" />
          <div class="strong" style="margin-bottom:6px">Envoi des devis et factures</div>
          <div class="grille-mail">
            <label>Serveur d'envoi (SMTP)<input type="text" v-model.trim="MAIL.smtpHote" :placeholder="serveurEnvoi().hote || 'automatique'" class="mono" /></label>
            <label>Port<input type="number" v-model.number="MAIL.smtpPort" :placeholder="String(serveurEnvoi().port)" /></label>
            <label>Adresse d'expédition<input type="text" v-model.trim="MAIL.expediteur" :placeholder="expediteur() || 'moi@exemple.ch'" autocomplete="off" /></label>
            <div></div>
          </div>
          <p class="hint" style="margin-top:6px">Laisse vide pour les valeurs automatiques. Même identifiant et même mot de passe que ci-dessus.</p>
          <div class="actions" style="margin-top:8px"><button class="btn btn-sm" :disabled="testSmtp || !MAIL.utilisateur || !mdpMail" @click="testerSmtp">{{ testSmtp ? 'Connexion…' : 'Tester l\'envoi' }}</button></div>

          <hr class="sep" />
          <p class="hint">
            Lecture des mails reçus : Fish ne déplace, ne marque comme lu ni ne supprime aucun mail. Il télécharge seulement les pièces jointes PDF et images des factures probables, puis les traite comme les documents de ton dossier.
            Utilise de préférence un <strong>mot de passe d'application</strong> (Gmail, Outlook, iCloud : obligatoire avec la validation en deux étapes ; Infomaniak : Manager › Sécurité) plutôt que ton mot de passe principal.
            Il est enregistré sur ce poste dans un fichier séparé, jamais dans les sauvegardes ni les exports. Connexion chiffrée (TLS) uniquement.
          </p>
        </div>
      </div>

      <div class="panel" style="max-width:760px">
        <div class="panel-head"><h2>Modèles et coûts</h2></div>
        <div class="panel-body">
          <div class="presets">
            <button v-for="(p, k) in PRESETS" :key="k" class="preset" :class="{ active: presetActif === k }" @click="appliquerPreset(k)">
              <div class="strong">{{ p.nom }}<span v-if="k === 'compromis'" class="muted small"> · recommandé</span></div>
              <div class="small muted">~{{ usd(coutPreset(k)) }} / mois</div>
            </button>
          </div>
          <p class="hint" style="margin-top:8px">Estimation pour un mois type : 60 documents, 2 lots de relations bancaires, 1 révision, 5 questions.</p>
        </div>
        <table class="table">
          <thead><tr><th>Tâche</th><th>Modèle</th><th class="num">Coût estimé</th></tr></thead>
          <tbody>
            <tr v-for="(t, k) in TACHES" :key="k">
              <td class="strong">{{ t.nom }}</td>
              <td style="width:300px">
                <select v-model="IA.modeles[k]">
                  <option v-for="(m, id) in MODELES" :key="id" :value="id">{{ m.nom }} — {{ m.note }}</option>
                </select>
              </td>
              <td class="num small">~{{ usdFin(coutEstime(k)) }} / {{ t.unite }}</td>
            </tr>
          </tbody>
        </table>
        <div class="panel-body hint" style="border-top:1px solid var(--line-2)">
          Pour la révision et le bouclement, garde Opus : ce sont des opérations rares où la justesse compte le plus.
          Avec Haiku, vérifie les premiers documents lus : il se trompe plus souvent sur les scans flous et les relevés de plusieurs pages.
        </div>
      </div>

      <div class="panel" style="max-width:760px">
        <div class="panel-head"><h2>Dépense réelle</h2><span class="small muted">calculée à partir de la consommation renvoyée par l'API</span></div>
        <div class="panel-body">
          <div class="kpis">
            <div class="kpi"><div class="kpi-label">Ce mois</div><div class="kpi-val">{{ usd(conso(moisCourant).cout) }}</div><div class="kpi-sub">{{ conso(moisCourant).appels }} appel(s)</div></div>
            <div class="kpi"><div class="kpi-label">Mois précédent</div><div class="kpi-val">{{ usd(conso(moisPrecedent).cout) }}</div><div class="kpi-sub">{{ conso(moisPrecedent).appels }} appel(s)</div></div>
          </div>
        </div>
        <table class="table table-compact" v-if="conso(moisCourant).appels">
          <tbody>
            <tr v-for="(c, k) in conso(moisCourant).taches" :key="k">
              <td>{{ TACHES[k]?.nom || k }}</td><td class="num muted">{{ c.appels }} appel(s)</td><td class="num">{{ usd(c.cout) }}</td>
              <td class="num small muted">{{ usdFin(c.cout / c.appels) }} / appel</td>
            </tr>
          </tbody>
        </table>
        <div class="panel-body hint" style="border-top:1px solid var(--line-2)">
          Ordre de grandeur indicatif, en dollars. Le montant facturé fait foi : page Usage sur console.anthropic.com, où tu peux aussi fixer une limite mensuelle.
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.presets { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
.preset { text-align: left; padding: 12px 14px; border: 1px solid var(--line); border-radius: var(--radius-lg); background: var(--card); cursor: pointer; }
.preset:hover { border-color: var(--navy-600); }
.preset.active { border-color: var(--navy-700); box-shadow: 0 0 0 3px var(--navy-100); background: var(--navy-50); }
.options { display: flex; flex-direction: column; gap: 8px; margin-top: 14px; }
.options .check { flex-wrap: wrap; }
.options .check .muted { flex-basis: 100%; margin-left: 22px; margin-top: -4px; }
.options .check.desactive { opacity: .65; }
.piste { display: flex; align-items: center; gap: 8px; margin-bottom: 4px; }
.presets-mail { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; margin-bottom: 12px; }
.grille-mail { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 10px 12px; }
.grille-mail label { display: flex; flex-direction: column; gap: 4px; font-size: 12.5px; color: var(--ink-3); }
.dossiers-mail { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 6px 12px; }
.btn-lancer { height: 40px; padding: 0 18px; font-size: 14px; }
.etape-t { display: flex; gap: 12px; padding: 10px 16px; border-bottom: 1px solid var(--line-2); }
.pastille-t { width: 22px; height: 22px; border-radius: 50%; flex-shrink: 0; display: flex; align-items: center; justify-content: center; font-size: 12px; font-weight: 700; border: 1px solid var(--line); color: var(--ink-4); }
.etape-t.fait .pastille-t { background: var(--navy-800); border-color: var(--navy-800); color: #fff; }
.etape-t.encours .pastille-t { border-color: var(--navy-600); color: var(--navy-700); box-shadow: 0 0 0 3px var(--navy-100); }
.etape-t.erreur .pastille-t { border-color: var(--danger); color: var(--danger); }
.etape-t.saute { opacity: .5; }
.depot { display: flex; align-items: center; gap: 16px; padding: 18px 20px; border: 2px dashed var(--line); border-radius: var(--radius-lg); background: var(--card); cursor: pointer; color: var(--navy-800); }
.depot:hover, .depot.actif { border-color: var(--navy-600); background: var(--navy-50); }
.split { grid-template-columns: minmax(0, 1fr) 460px; }
.groupe { display: flex; justify-content: space-between; padding: 10px 14px 6px; font-weight: 600; font-size: 12.5px; border-bottom: 1px solid var(--line); background: var(--bg-2); }
.groupe:first-child { border-radius: var(--radius-lg) var(--radius-lg) 0 0; }
.apercu { height: 340px; background: var(--bg-2); border-bottom: 1px solid var(--line-2); display: flex; align-items: center; justify-content: center; }
.apercu iframe { width: 100%; height: 100%; border: 0; }
.apercu img { max-width: 100%; max-height: 100%; object-fit: contain; }
.constat { display: flex; gap: 12px; align-items: flex-start; padding: 11px 16px; border-bottom: 1px solid var(--line-2); cursor: pointer; }
.constat:last-child { border-bottom: 0; }
.constat:hover { background: var(--navy-50); }
.constat .tag { margin-top: 2px; }
.barre { height: 4px; background: var(--line-2); }
.barre div { height: 100%; background: var(--navy-700); transition: width .3s; }
.etape { display: flex; gap: 12px; padding: 11px 16px; border-bottom: 1px solid var(--line-2); }
.etape.click { cursor: pointer; }
.etape.click:hover { background: var(--navy-50); }
.pastille { width: 22px; height: 22px; border-radius: 50%; flex-shrink: 0; display: flex; align-items: center; justify-content: center; font-size: 12px; font-weight: 700; border: 1px solid var(--line); color: var(--ink-3); }
.pastille.ok { background: var(--navy-800); border-color: var(--navy-800); color: #fff; }
.pastille.a_faire { border-color: var(--danger); color: var(--danger); }
.pastille.attention { border-color: var(--navy-600); color: var(--navy-700); }
.chat { display: flex; flex-direction: column; height: calc(100vh - 210px); min-height: 420px; }
.fil { flex: 1; overflow-y: auto; padding: 18px; display: flex; flex-direction: column; gap: 10px; }
.bulle { max-width: 78%; padding: 10px 14px; border-radius: 14px; white-space: pre-wrap; line-height: 1.5; }
.bulle.user { align-self: flex-end; background: var(--navy-800); color: #fff; border-bottom-right-radius: 4px; }
.bulle.assistant { align-self: flex-start; background: var(--bg-2); border: 1px solid var(--line-2); border-bottom-left-radius: 4px; }
.saisie-chat { display: flex; gap: 8px; padding: 12px; border-top: 1px solid var(--line-2); align-items: flex-end; }
</style>
