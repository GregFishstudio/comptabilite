<script setup>
import { ref, computed, watch } from 'vue'
import {
  state, ui, calculs, documentsIdx, achatsIdx, contactDe, toast, naviguer, estOuvert,
  importerTransactions, rapprocher, annulerRapprochement, ignorerTransaction, suggestions, rapprochementAutomatique,
} from '../store.js'
import { soldeCompte } from '../lib/compta.js'
import { lireCamt, lireCSV, transactionsDepuisCSV } from '../lib/camt.js'
import { normaliserIban, formaterIban, formaterReference } from '../lib/qrbill.js'
import { chf, chfSigne, dateCH, r2, uid, nomContact } from '../lib/format.js'
import CompteSelect from '../components/CompteSelect.vue'
import TvaSelect from '../components/TvaSelect.vue'
import StatutTag from '../components/StatutTag.vue'
import Modal from '../components/Modal.vue'
import Icon from '../components/Icon.vue'
import { ouvrirFichier } from '../lib/export.js'

const banqueId = ref(state.comptesBancaires[0]?.id)
const banque = computed(() => state.comptesBancaires.find((b) => b.id === banqueId.value))
const filtre = ref(ui.params.transaction ? 'toutes' : 'ouverte')
const recherche = ref('')
const selId = ref(ui.params.transaction || null)
if (ui.params.transaction) {
  const tx = state.transactions.find((t) => t.id === ui.params.transaction)
  if (tx) banqueId.value = tx.compteBancaireId
}

const transactions = computed(() => {
  const q = recherche.value.toLowerCase().trim()
  return state.transactions
    .filter((t) => t.compteBancaireId === banqueId.value)
    .filter((t) => filtre.value === 'toutes' || t.statut === filtre.value)
    .filter((t) => !q || [t.libelle, t.contrepartie, t.reference, String(t.montant)].join(' ').toLowerCase().includes(q))
    .sort((a, b) => b.date.localeCompare(a.date) || b.montant - a.montant)
})
const compteurs = computed(() => {
  const c = { ouverte: 0, rapprochee: 0, ignoree: 0, toutes: 0 }
  for (const t of state.transactions) if (t.compteBancaireId === banqueId.value) { c[t.statut]++; c.toutes++ }
  return c
})
const soldeComptable = computed(() => (banque.value ? soldeCompte(banque.value.compte, banque.value.releve?.date) : 0))
const sel = computed(() => state.transactions.find((t) => t.id === selId.value))

const STATUTS = { ouverte: 'À rapprocher', rapprochee: 'Rapprochée', ignoree: 'Ignorée' }

// ── Import camt ─────────────────────────────────────
const inputCamt = ref(null)
const inputCsv = ref(null)
const apercuImport = ref(null)

const lireCamtFichiers = async (e) => {
  const fichiers = [...e.target.files]
  e.target.value = ''
  const releves = []
  for (const f of fichiers) {
    try {
      const { releves: r } = lireCamt(await f.text())
      r.forEach((x) => releves.push({ ...x, fichier: f.name }))
    } catch (err) {
      toast(`${f.name} : ${err.message}`, 'erreur')
    }
  }
  if (!releves.length) return
  apercuImport.value = releves.map((r) => ({
    ...r,
    banqueId: state.comptesBancaires.find((b) => [normaliserIban(b.iban), normaliserIban(b.qrIban)].includes(normaliserIban(r.iban)))?.id || banqueId.value,
  }))
}

const confirmerImport = () => {
  let ajoutees = 0, doublons = 0
  for (const r of apercuImport.value) {
    const res = importerTransactions(r.banqueId, r.transactions, r.fichier)
    ajoutees += res.ajoutees; doublons += res.doublons
    const b = state.comptesBancaires.find((x) => x.id === r.banqueId)
    if (b && r.soldeCloture != null && (!b.releve || r.dateCloture >= b.releve.date)) b.releve = { solde: r.soldeCloture, date: r.dateCloture }
  }
  apercuImport.value = null
  const auto = rapprochementAutomatique()
  filtre.value = 'ouverte'
  toast(`${ajoutees} mouvement(s) importé(s)${doublons ? `, ${doublons} doublon(s) ignoré(s)` : ''}${auto ? `, ${auto} rapproché(s) automatiquement` : ''}.`)
}

// ── Import CSV ──────────────────────────────────────
const csv = ref(null)
const lireCsvFichier = async (e) => {
  const f = e.target.files[0]
  e.target.value = ''
  if (!f) return
  const { colonnes, lignes } = lireCSV(await f.text())
  const trouve = (re) => { const i = colonnes.findIndex((c) => re.test(c)); return i >= 0 ? i : '' }
  csv.value = {
    fichier: f.name, colonnes, lignes,
    mapping: {
      date: trouve(/date|datum|buchung/i), libelle: trouve(/libell|texte|text|descr|motif|buchungstext/i),
      montant: trouve(/^montant$|^amount$|^betrag$/i), credit: trouve(/cr[ée]dit|gutschrift|eingang/i),
      debit: trouve(/d[ée]bit|belastung|ausgang/i), reference: trouve(/r[ée]f|referenz/i),
    },
  }
}
const apercuCsv = computed(() => (csv.value ? transactionsDepuisCSV(csv.value.lignes, csv.value.mapping) : []))
const importerCsv = () => {
  const res = importerTransactions(banqueId.value, apercuCsv.value, csv.value.fichier)
  csv.value = null
  const auto = rapprochementAutomatique(banqueId.value)
  toast(`${res.ajoutees} mouvement(s) importé(s)${res.doublons ? `, ${res.doublons} doublon(s)` : ''}${auto ? `, ${auto} rapproché(s)` : ''}.`)
}

const autoRapprocher = () => {
  const n = rapprochementAutomatique(banqueId.value)
  toast(n ? `${n} mouvement(s) rapproché(s).` : 'Aucune correspondance sûre trouvée.')
}

// ── Rapprochement manuel ────────────────────────────
const repartition = ref([])
const affectation = ref({ compte: '', codeTva: '', libelle: '', regle: false, texteRegle: '' })
const rechercheDoc = ref('')
watch(selId, () => {
  repartition.value = []
  rechercheDoc.value = ''
  affectation.value = { compte: '', codeTva: '', libelle: '', regle: false, texteRegle: sel.value?.contrepartie || '' }
}, { immediate: true })

const propositions = computed(() => (sel.value && sel.value.statut === 'ouverte' ? suggestions(sel.value) : []))
const restant = computed(() => (sel.value ? r2(sel.value.montant - repartition.value.reduce((s, a) => s + a.montant, 0)) : 0))

const libelleCible = (a) => {
  if (a.type === 'document') { const d = documentsIdx.value.get(a.id); return `${d?.type === 'avoir' ? 'Avoir' : 'Facture'} ${d?.numero} — ${nomContact(contactDe(d))}` }
  if (a.type === 'achat') { const x = achatsIdx.value.get(a.id); return `${x?.numero} — ${nomContact(contactDe(x))}${x?.numeroFournisseur ? ' n° ' + x.numeroFournisseur : ''}` }
  return `${a.compte} ${state.comptes.find((c) => c.numero === a.compte)?.nom || ''}${a.codeTva ? ' · ' + a.codeTva : ''}`
}
const soldeCible = (a) => (a.type === 'compte' ? null : Math.abs(calculs.value.get(a.id)?.solde || 0))

const documentsCandidats = computed(() => {
  if (!sel.value) return []
  const q = rechercheDoc.value.toLowerCase().trim()
  const entrant = sel.value.montant > 0
  const res = []
  for (const d of state.documents) {
    if (!estOuvert(d)) continue
    if (entrant ? d.type !== 'facture' : d.type !== 'avoir') continue
    res.push({ type: 'document', id: d.id, texte: `${d.numero} ${nomContact(contactDe(d))}`, solde: calculs.value.get(d.id).solde })
  }
  if (!entrant) for (const a of state.achats) {
    const c = calculs.value.get(a.id)
    if (a.statut !== 'enregistre' || Math.abs(c.solde) < 0.005) continue
    res.push({ type: 'achat', id: a.id, texte: `${a.numero} ${nomContact(contactDe(a))} ${a.numeroFournisseur}`, solde: c.solde })
  }
  return res.filter((x) => !q || x.texte.toLowerCase().includes(q) || chf(x.solde).includes(q)).slice(0, 12)
})

const ajouterRepartition = (cible) => {
  if (repartition.value.some((a) => a.type === cible.type && a.id === cible.id)) return
  const sens = Math.sign(sel.value.montant)
  const solde = Math.abs(calculs.value.get(cible.id)?.solde || 0)
  const reste = Math.abs(restant.value)
  repartition.value.push({ type: cible.type, id: cible.id, montant: r2(sens * Math.min(solde || reste, reste)), solder: false, compteEcart: cible.type === 'achat' ? '4900' : '6940' })
}

const appliquerSuggestion = (s) => {
  if (s.type === 'compte') {
    affectation.value = { ...affectation.value, compte: s.compte, codeTva: s.codeTva, libelle: s.libelle }
    return affecter()
  }
  // Correspondance exacte : rapprochement direct
  if (Math.abs(s.solde - Math.abs(sel.value.montant)) < 0.005 && !repartition.value.length) {
    rapprocher(sel.value, [{ type: s.type, id: s.id, montant: sel.value.montant }])
    return suivante()
  }
  ajouterRepartition(s)
}

const validerRepartition = () => {
  if (Math.abs(restant.value) > 0.004) return toast('La répartition doit égaler le montant du mouvement.', 'erreur')
  rapprocher(sel.value, repartition.value.map((a) => {
    const al = { type: a.type, id: a.id, compte: a.compte, codeTva: a.codeTva, libelle: a.libelle, montant: a.montant }
    if (a.solder && a.type !== 'compte') {
      const ecart = r2(soldeCible(a) - Math.abs(a.montant))
      if (Math.abs(ecart) > 0.004) al.ecart = { montant: ecart, compte: a.compteEcart }
    }
    return al
  }))
  suivante()
}

const affecter = () => {
  const a = affectation.value
  if (!a.compte) return toast('Choisis un compte.', 'erreur')
  if (repartition.value.length) {
    if (Math.abs(restant.value) < 0.005) return toast('Rien à affecter : le montant est déjà réparti.', 'erreur')
    repartition.value.push({ type: 'compte', compte: a.compte, codeTva: a.codeTva, libelle: a.libelle, montant: restant.value })
    return
  }
  if (a.regle && a.texteRegle.trim()) {
    state.regles.push({ id: uid(), texte: a.texteRegle.trim(), sens: sel.value.montant > 0 ? 'credit' : 'debit', compte: a.compte, codeTva: a.codeTva, libelle: a.libelle })
  }
  rapprocher(sel.value, [{ type: 'compte', compte: a.compte, codeTva: a.codeTva, libelle: a.libelle, montant: sel.value.montant }])
  suivante()
}

const suivante = () => {
  const ouvertes = transactions.value.filter((t) => t.statut === 'ouverte' && t.id !== selId.value)
  selId.value = ouvertes[0]?.id || null
}

const ouvrirCible = (a) => {
  if (a.type === 'document') naviguer('document', { id: a.id })
  if (a.type === 'achat') naviguer('achats', { id: a.id })
}
</script>

<template>
  <div class="page page-wide">
    <div class="page-head">
      <div>
        <h1>Banque</h1>
        <div class="sub" v-if="banque">{{ banque.nom }} · {{ formaterIban(banque.iban) || 'IBAN non renseigné' }} · compte {{ banque.compte }}</div>
      </div>
      <div class="actions">
        <div class="seg" v-if="state.comptesBancaires.length > 1">
          <button v-for="b in state.comptesBancaires" :key="b.id" :class="{ active: b.id === banqueId }" @click="banqueId = b.id; selId = null">{{ b.nom }}</button>
        </div>
        <button class="btn" @click="inputCsv.click()"><Icon name="upload" :size="14" /> CSV</button>
        <button class="btn" @click="autoRapprocher"><Icon name="bolt" :size="14" /> Rapprocher auto</button>
        <button class="btn btn-primary" @click="inputCamt.click()"><Icon name="upload" :size="14" /> Importer camt.053 / 054</button>
        <input ref="inputCamt" type="file" accept=".xml,.053,.054,.052" multiple style="display:none" @change="lireCamtFichiers" />
        <input ref="inputCsv" type="file" accept=".csv,.txt" style="display:none" @change="lireCsvFichier" />
      </div>
    </div>

    <div v-if="!banque" class="notice">Aucun compte bancaire. Ajoute-le dans <a href="#" @click.prevent="naviguer('parametres', { onglet: 'banques' })">Paramètres › Banques</a>.</div>
    <template v-else>
      <div class="kpis" style="margin-bottom:16px">
        <div class="kpi">
          <div class="kpi-label">Solde comptable{{ banque.releve ? ' au ' + dateCH(banque.releve.date) : '' }}</div>
          <div class="kpi-val">{{ chf(soldeComptable) }}</div>
          <div class="kpi-sub">Compte {{ banque.compte }}</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">Solde du relevé bancaire</div>
          <div class="kpi-val">{{ banque.releve ? chf(banque.releve.solde) : '—' }}</div>
          <div class="kpi-sub">{{ banque.releve ? 'Dernier camt importé' : 'Importe un camt.053 pour contrôler' }}</div>
        </div>
        <div class="kpi" v-if="banque.releve">
          <div class="kpi-label">Écart</div>
          <div class="kpi-val" :class="{ neg: Math.abs(soldeComptable - banque.releve.solde) > 0.004 }">{{ chf(soldeComptable - banque.releve.solde) }}</div>
          <div class="kpi-sub">{{ Math.abs(soldeComptable - banque.releve.solde) > 0.004 ? 'Mouvements non rapprochés ou solde initial manquant' : 'Comptabilité concordante' }}</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">À rapprocher</div>
          <div class="kpi-val">{{ compteurs.ouverte }}</div>
          <div class="kpi-sub">{{ compteurs.rapprochee }} rapprochés</div>
        </div>
      </div>

      <div class="split">
        <div>
          <div class="toolbar">
            <input v-model="recherche" type="search" placeholder="Libellé, montant, référence…" />
            <div class="seg">
              <button v-for="[id, l] in [['ouverte', 'À rapprocher'], ['rapprochee', 'Rapprochés'], ['ignoree', 'Ignorés'], ['toutes', 'Tous']]" :key="id" :class="{ active: filtre === id }" @click="filtre = id">
                {{ l }} <span class="muted small">{{ compteurs[id] }}</span>
              </button>
            </div>
          </div>
          <div class="panel">
            <table class="table" v-if="transactions.length">
              <thead><tr><th>Date</th><th>Contrepartie / libellé</th><th class="num">Montant</th><th>Statut</th></tr></thead>
              <tbody>
                <tr v-for="t in transactions" :key="t.id" class="click" :class="{ sel: t.id === selId }" @click="selId = t.id">
                  <td class="w1">{{ dateCH(t.date) }}</td>
                  <td style="max-width:0; width:100%">
                    <div class="ellipsis strong">{{ t.contrepartie || t.libelle || '—' }}</div>
                    <div class="ellipsis small muted" v-if="t.contrepartie && t.libelle">{{ t.libelle }}</div>
                    <div class="ellipsis small" v-if="t.statut === 'rapprochee'" style="color:var(--navy-700)">→ {{ t.allocations.map(libelleCible).join(' · ') }}</div>
                  </td>
                  <td class="num strong" :class="{ neg: t.montant < 0 }">{{ chfSigne(t.montant) }}</td>
                  <td class="w1"><StatutTag :statut="STATUTS[t.statut]" /></td>
                </tr>
              </tbody>
            </table>
            <div v-else class="empty">
              {{ compteurs.toutes ? 'Aucun mouvement dans ce filtre.' : 'Aucun mouvement. Importe un relevé camt.053 (e-banking › relevés › format ISO 20022).' }}
            </div>
          </div>
        </div>

        <!-- Panneau de rapprochement -->
        <div v-if="sel" class="panel sticky">
          <div class="panel-head">
            <h2>{{ dateCH(sel.date) }} · <span :class="{ neg: sel.montant < 0 }">{{ chfSigne(sel.montant) }}</span></h2>
            <button class="btn btn-ghost btn-icon" @click="selId = null"><Icon name="x" :size="14" /></button>
          </div>
          <div class="panel-body small" style="display:flex; flex-direction:column; gap:4px">
            <div v-if="sel.contrepartie"><span class="muted">Contrepartie</span> {{ sel.contrepartie }}</div>
            <div v-if="sel.libelle"><span class="muted">Libellé</span> {{ sel.libelle }}</div>
            <div v-if="sel.reference" class="mono"><span class="muted" style="font-family:var(--font)">Référence</span> {{ formaterReference(sel.reference) }}</div>
            <div v-if="sel.valeur && sel.valeur !== sel.date"><span class="muted">Valeur</span> {{ dateCH(sel.valeur) }}</div>
          </div>

          <!-- Déjà rapproché -->
          <template v-if="sel.statut === 'rapprochee'">
            <table class="table table-compact" style="border-top:1px solid var(--line)">
              <tbody>
                <tr v-for="(a, i) in sel.allocations" :key="i" :class="{ click: a.type !== 'compte' }" @click="ouvrirCible(a)">
                  <td>{{ libelleCible(a) }}<div v-if="a.ecart" class="small muted">écart {{ chf(a.ecart.montant) }} sur {{ a.ecart.compte }}</div></td>
                  <td class="num">{{ chf(a.montant) }}</td>
                </tr>
              </tbody>
            </table>
            <div v-if="sel.justificatif" class="panel-body small">Justificatif : <a href="#" @click.prevent="ouvrirFichier(sel.justificatif)">{{ sel.justificatif.split(/[\\/]/).pop() }}</a></div>
            <div class="modal-foot"><button class="btn" @click="annulerRapprochement(sel)">Annuler le rapprochement</button></div>
          </template>

          <template v-else-if="sel.statut === 'ignoree'">
            <div class="panel-body muted">Mouvement ignoré (non comptabilisé).</div>
            <div class="modal-foot"><button class="btn" @click="ignorerTransaction(sel)">Rétablir</button></div>
          </template>

          <template v-else>
            <!-- Suggestions -->
            <div class="bloc" v-if="propositions.length">
              <div class="section-title" style="margin-top:0">Suggestions</div>
              <div v-for="s in propositions.slice(0, 5)" :key="s.type + (s.id || s.regleId)" class="sugg" @click="appliquerSuggestion(s)">
                <div style="min-width:0">
                  <div class="ellipsis strong">{{ libelleCible(s) }}</div>
                  <div class="small muted">{{ s.raisons.join(' · ') }}</div>
                </div>
                <div class="num">{{ s.solde != null ? chf(s.solde) : '' }}</div>
              </div>
            </div>

            <!-- Répartition en cours -->
            <div class="bloc" v-if="repartition.length">
              <div class="section-title" style="margin-top:0">Répartition</div>
              <div v-for="(a, i) in repartition" :key="i" class="rep">
                <div class="ellipsis small">{{ libelleCible(a) }}</div>
                <input type="number" v-model.number="a.montant" step="0.01" style="width:100px; height:26px" />
                <button class="btn btn-ghost btn-icon" @click="repartition.splice(i, 1)"><Icon name="x" :size="13" /></button>
                <label v-if="(a.type === 'achat' || (a.type === 'document' && sel.montant > 0)) && Math.abs(soldeCible(a) - Math.abs(a.montant)) > 0.004" class="check small span-rep">
                  <input type="checkbox" v-model="a.solder" /> Solder (écart {{ chf(soldeCible(a) - Math.abs(a.montant)) }}) sur
                  <CompteSelect v-model="a.compteEcart" style="height:24px; width:160px" />
                </label>
              </div>
              <div class="rep-foot">
                <span class="small">Reste à répartir <strong :class="{ neg: Math.abs(restant) > 0.004 }">{{ chf(restant) }}</strong></span>
                <button class="btn btn-primary btn-sm" :disabled="Math.abs(restant) > 0.004" @click="validerRepartition">Valider</button>
              </div>
            </div>

            <!-- Recherche de pièces ouvertes -->
            <div class="bloc">
              <div class="section-title" style="margin-top:0">{{ sel.montant > 0 ? 'Factures ouvertes' : 'Factures fournisseurs / avoirs ouverts' }}</div>
              <input v-model="rechercheDoc" type="search" placeholder="Numéro, nom, montant…" style="margin-bottom:6px" />
              <div v-for="c in documentsCandidats" :key="c.id" class="sugg" @click="ajouterRepartition(c)">
                <div class="ellipsis">{{ c.texte }}</div>
                <div class="num">{{ chf(c.solde) }}</div>
              </div>
              <div v-if="!documentsCandidats.length" class="small muted">Aucune pièce ouverte.</div>
            </div>

            <!-- Affectation à un compte -->
            <div class="bloc">
              <div class="section-title" style="margin-top:0">Affecter à un compte</div>
              <div class="grid g2">
                <CompteSelect v-model="affectation.compte" vide="Compte…" class="span2" />
                <TvaSelect v-model="affectation.codeTva" :types="sel.montant > 0 ? ['vente'] : ['achat', 'invest']" />
                <input type="text" v-model="affectation.libelle" placeholder="Libellé (optionnel)" />
                <label class="check small span2" v-if="!repartition.length">
                  <input type="checkbox" v-model="affectation.regle" /> Mémoriser : si le texte contient
                  <input type="text" v-model="affectation.texteRegle" :disabled="!affectation.regle" style="height:24px; flex:1" />
                </label>
              </div>
              <div style="display:flex; gap:6px; margin-top:8px">
                <button class="btn btn-sm" @click="ignorerTransaction(sel); suivante()">Ignorer</button>
                <span class="spacer"></span>
                <button class="btn btn-primary btn-sm" @click="affecter">{{ repartition.length ? 'Ajouter le reste' : 'Comptabiliser' }}</button>
              </div>
            </div>
          </template>
        </div>
      </div>
    </template>

    <!-- Confirmation import camt -->
    <Modal v-if="apercuImport" titre="Import de relevés bancaires" taille="lg" @fermer="apercuImport = null">
      <table class="table">
        <thead><tr><th>Fichier</th><th>IBAN</th><th>Période</th><th class="num">Mouvements</th><th class="num">Solde final</th><th>Compte</th></tr></thead>
        <tbody>
          <tr v-for="(r, i) in apercuImport" :key="i">
            <td class="ellipsis small" style="max-width:180px">{{ r.fichier }}</td>
            <td class="mono small">{{ formaterIban(r.iban) }}</td>
            <td class="nowrap small">{{ r.transactions.length ? dateCH(r.transactions.map((t) => t.date).sort()[0]) + ' – ' + dateCH(r.transactions.map((t) => t.date).sort().at(-1)) : '—' }}</td>
            <td class="num">{{ r.transactions.length }}</td>
            <td class="num">{{ r.soldeCloture != null ? chf(r.soldeCloture) : '—' }}</td>
            <td>
              <select v-model="r.banqueId" style="width:160px">
                <option v-for="b in state.comptesBancaires" :key="b.id" :value="b.id">{{ b.nom }}</option>
              </select>
            </td>
          </tr>
        </tbody>
      </table>
      <p class="hint" style="margin-top:12px">Les mouvements déjà importés sont détectés et ignorés. Les correspondances sûres (référence QR ou numéro de facture + montant exact, règles) sont rapprochées automatiquement.</p>
      <template #pied>
        <button class="btn" @click="apercuImport = null">Annuler</button>
        <button class="btn btn-primary" @click="confirmerImport">Importer</button>
      </template>
    </Modal>

    <!-- Import CSV -->
    <Modal v-if="csv" titre="Import CSV" taille="lg" @fermer="csv = null">
      <div class="grid g3">
        <div class="field" v-for="[k, l] in [['date', 'Date *'], ['libelle', 'Libellé *'], ['montant', 'Montant (signé)'], ['credit', 'ou Crédit'], ['debit', 'et Débit'], ['reference', 'Référence']]" :key="k">
          <label class="label">{{ l }}</label>
          <select v-model="csv.mapping[k]">
            <option value="">—</option>
            <option v-for="(c, i) in csv.colonnes" :key="i" :value="i">{{ c }}</option>
          </select>
        </div>
      </div>
      <div class="section-title">Aperçu — {{ apercuCsv.length }} mouvement(s) reconnu(s) sur {{ csv.lignes.length }} lignes</div>
      <table class="table table-compact">
        <tbody>
          <tr v-for="(t, i) in apercuCsv.slice(0, 6)" :key="i">
            <td class="w1">{{ dateCH(t.date) }}</td><td class="ellipsis" style="max-width:420px">{{ t.libelle }}</td><td class="num">{{ chfSigne(t.montant) }}</td>
          </tr>
        </tbody>
      </table>
      <template #pied>
        <button class="btn" @click="csv = null">Annuler</button>
        <button class="btn btn-primary" :disabled="!apercuCsv.length" @click="importerCsv">Importer dans {{ banque?.nom }}</button>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.split { grid-template-columns: minmax(0, 1fr) 420px; }
.bloc { padding: 12px 14px; border-top: 1px solid var(--line); }
.sugg { display: flex; justify-content: space-between; gap: 10px; align-items: center; padding: 6px 8px; border: 1px solid var(--line); border-radius: var(--radius); margin-bottom: 4px; cursor: pointer; }
.sugg:hover { border-color: var(--navy-700); background: var(--navy-50); }
.rep { display: grid; grid-template-columns: 1fr auto auto; gap: 4px; align-items: center; padding: 4px 0; border-bottom: 1px solid var(--line-2); }
.span-rep { grid-column: 1 / -1; flex-wrap: wrap; }
.rep-foot { display: flex; justify-content: space-between; align-items: center; margin-top: 8px; }
.check input[type="text"] { min-width: 80px; }
</style>
