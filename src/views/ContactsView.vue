<script setup>
import { ref, computed } from 'vue'
import { state, calculs, contactsIdx, creerContact, contactUtilise, naviguer, toast, confirmer } from '../store.js'
import { chf, dateCH, nomContact, telechargerCSV } from '../lib/format.js'
import { lireCSV } from '../lib/camt.js'
import CompteSelect from '../components/CompteSelect.vue'
import StatutTag from '../components/StatutTag.vue'
import Modal from '../components/Modal.vue'
import Icon from '../components/Icon.vue'

const recherche = ref('')
const filtre = ref('tous')
const selId = ref(null)
const sel = computed(() => contactsIdx.value.get(selId.value))

const liste = computed(() => {
  const q = recherche.value.toLowerCase().trim()
  return state.contacts
    .filter((c) => filtre.value === 'tous' || c.type === filtre.value || c.type === 'les deux')
    .filter((c) => !q || [nomContact(c), c.prenom, c.nom, c.email, c.localite, c.numero, c.telephone].join(' ').toLowerCase().includes(q))
    .sort((a, b) => nomContact(a).localeCompare(nomContact(b)))
})

const soldes = computed(() => {
  const m = new Map()
  for (const d of state.documents) {
    if (d.type !== 'facture' || d.statut !== 'emis') continue
    m.set(d.contactId, (m.get(d.contactId) || 0) + calculs.value.get(d.id).solde)
  }
  for (const a of state.achats) {
    if (a.statut !== 'enregistre') continue
    m.set(a.contactId, (m.get(a.contactId) || 0) - calculs.value.get(a.id).solde)
  }
  return m
})

const historique = computed(() => {
  if (!sel.value) return []
  return [
    ...state.documents.filter((d) => d.contactId === sel.value.id).map((d) => ({ id: d.id, type: d.type, numero: d.numero, date: d.date, total: calculs.value.get(d.id).total, statut: calculs.value.get(d.id).statutAffiche, lien: () => naviguer('document', { id: d.id }) })),
    ...state.achats.filter((a) => a.contactId === sel.value.id).map((a) => ({ id: a.id, type: 'achat', numero: a.numero, date: a.date, total: calculs.value.get(a.id).total, statut: calculs.value.get(a.id).statutAffiche, lien: () => naviguer('achats', { id: a.id }) })),
  ].sort((a, b) => b.date.localeCompare(a.date))
})

const nouveau = () => { selId.value = creerContact({ type: filtre.value === 'fournisseur' ? 'fournisseur' : 'client' }).id }
const supprimer = async () => {
  if (contactUtilise(sel.value.id)) return toast('Ce contact est utilisé dans des documents : suppression impossible.', 'erreur')
  if (!(await confirmer({ titre: `Supprimer ${nomContact(sel.value) || 'ce contact'} ?`, message: 'Le contact sera supprimé définitivement.', bouton: 'Supprimer', danger: true }))) return
  state.contacts.splice(state.contacts.findIndex((c) => c.id === sel.value.id), 1)
  selId.value = null
}

// ── Import CSV ──────────────────────────────────────
const CHAMPS = [
  ['societe', 'Société'], ['civilite', 'Civilité'], ['prenom', 'Prénom'], ['nom', 'Nom'],
  ['rue', 'Rue'], ['numeroRue', 'N°'], ['npa', 'NPA'], ['localite', 'Localité'], ['pays', 'Pays'],
  ['email', 'E-mail'], ['telephone', 'Téléphone'], ['ide', 'IDE'],
]
const DETECTION = {
  societe: /soci|entreprise|company|firma|raison/i, civilite: /civil|titre|anrede|salut/i, prenom: /pr[ée]nom|first|vorname/i,
  nom: /^nom$|^name$|last|nachname|nom de famille/i, rue: /rue|street|stra|adresse|address/i, numeroRue: /^n[°o]$|num[ée]ro|hausnr|no\.?$/i,
  npa: /npa|zip|plz|postal|code postal/i, localite: /localit|ville|city|ort|lieu/i, pays: /pays|country|land/i,
  email: /mail/i, telephone: /t[ée]l|phone|mobile/i, ide: /ide|uid|tva|mwst/i,
}
const imp = ref(null)
const fichierCsv = ref(null)
const choisirCsv = () => fichierCsv.value.click()
const lireFichier = async (e) => {
  const f = e.target.files[0]
  e.target.value = ''
  if (!f) return
  const { colonnes, lignes } = lireCSV(await f.text())
  const mapping = {}
  for (const [k] of CHAMPS) {
    const i = colonnes.findIndex((c) => DETECTION[k].test(c.trim()))
    mapping[k] = i >= 0 && !Object.values(mapping).includes(i) ? i : ''
  }
  imp.value = { colonnes, lignes, mapping, type: 'client' }
}
const importer = () => {
  const { lignes, mapping, type } = imp.value
  let n = 0
  for (const row of lignes) {
    const v = (k) => (mapping[k] === '' ? '' : (row[mapping[k]] || '').trim())
    if (!v('societe') && !v('nom') && !v('prenom')) continue
    creerContact(Object.fromEntries([['type', type], ...CHAMPS.map(([k]) => [k, v(k)]), ['pays', (v('pays') || 'CH').slice(0, 2).toUpperCase()]]))
    n++
  }
  imp.value = null
  toast(`${n} contact(s) importé(s).`)
}

const exporter = () => telechargerCSV('contacts.csv', [
  ['Numéro', 'Type', ...CHAMPS.map(([, l]) => l)],
  ...liste.value.map((c) => [c.numero, c.type, ...CHAMPS.map(([k]) => c[k] || '')]),
])
</script>

<template>
  <div class="page page-wide">
    <div class="page-head">
      <div>
        <h1>Contacts</h1>
        <div class="sub">{{ state.contacts.length }} contacts</div>
      </div>
      <div class="actions">
        <button class="btn" @click="choisirCsv"><Icon name="upload" :size="14" /> Importer CSV</button>
        <input ref="fichierCsv" type="file" accept=".csv,.txt" style="display:none" @change="lireFichier" />
        <button class="btn" @click="exporter"><Icon name="download" :size="14" /> CSV</button>
        <button class="btn btn-primary" @click="nouveau"><Icon name="plus" :size="14" /> Contact</button>
      </div>
    </div>

    <div class="split" :style="sel ? '' : 'grid-template-columns:minmax(0, 1fr)'">
      <div>
        <div class="toolbar">
          <input v-model="recherche" type="search" placeholder="Nom, localité, e-mail…" />
          <div class="seg">
            <button v-for="[id, l] in [['tous', 'Tous'], ['client', 'Clients'], ['fournisseur', 'Fournisseurs']]" :key="id" :class="{ active: filtre === id }" @click="filtre = id">{{ l }}</button>
          </div>
        </div>
        <div class="panel">
          <table class="table" v-if="liste.length">
            <thead><tr><th>N°</th><th>Nom</th><th>Localité</th><th>E-mail</th><th>Téléphone</th><th>Type</th><th class="num">Solde</th></tr></thead>
            <tbody>
              <tr v-for="c in liste" :key="c.id" class="click" :class="{ sel: c.id === selId }" @click="selId = c.id">
                <td class="mono w1">{{ c.numero }}</td>
                <td class="strong ellipsis" style="max-width:0; width:42%" :title="nomContact(c)">{{ nomContact(c) || '(sans nom)' }}</td>
                <td class="ellipsis" style="max-width:0; width:27%">{{ [c.npa, c.localite].filter(Boolean).join(' ') }}</td>
                <td class="ellipsis muted" style="max-width:0; width:27%" :title="c.email">{{ c.email }}</td>
                <td class="nowrap muted">{{ c.telephone }}</td>
                <td class="w1 small muted">{{ c.type }}</td>
                <td class="num">{{ soldes.get(c.id) ? chf(soldes.get(c.id)) : '' }}</td>
              </tr>
            </tbody>
          </table>
          <div v-else class="empty">Aucun contact.</div>
        </div>
      </div>

      <div v-if="sel" class="panel sticky">
        <div class="panel-head">
          <h2>{{ nomContact(sel) || 'Nouveau contact' }} <span class="mono muted">{{ sel.numero }}</span></h2>
          <button class="btn btn-ghost btn-icon" @click="selId = null"><Icon name="x" :size="14" /></button>
        </div>
        <div class="panel-body grid g6">
          <div class="field span-all">
            <div class="seg">
              <button v-for="[id, l] in [['client', 'Client'], ['fournisseur', 'Fournisseur'], ['les deux', 'Les deux']]" :key="id" :class="{ active: sel.type === id }" @click="sel.type = id">{{ l }}</button>
            </div>
          </div>
          <div class="field span-all"><label class="label">Société</label><input type="text" v-model="sel.societe" /></div>
          <div class="field"><label class="label">Civilité</label><input type="text" v-model="sel.civilite" /></div>
          <div class="field span2"><label class="label">Prénom</label><input type="text" v-model="sel.prenom" /></div>
          <div class="field span3"><label class="label">Nom</label><input type="text" v-model="sel.nom" /></div>
          <div class="field" style="grid-column:span 5"><label class="label">Rue</label><input type="text" v-model="sel.rue" /></div>
          <div class="field"><label class="label">N°</label><input type="text" v-model="sel.numeroRue" /></div>
          <div class="field"><label class="label">Pays</label><input type="text" v-model="sel.pays" maxlength="2" style="text-transform:uppercase" /></div>
          <div class="field"><label class="label">NPA</label><input type="text" v-model="sel.npa" /></div>
          <div class="field" style="grid-column:span 4"><label class="label">Localité</label><input type="text" v-model="sel.localite" /></div>
          <div class="field span3"><label class="label">E-mail</label><input type="email" v-model="sel.email" /></div>
          <div class="field span3"><label class="label">Téléphone</label><input type="text" v-model="sel.telephone" /></div>
          <div class="field span3"><label class="label">IDE / N° TVA</label><input type="text" v-model="sel.ide" /></div>
          <div class="field span3"><label class="label">Délai de paiement (jours)</label><input type="number" v-model.number="sel.delaiPaiement" placeholder="défaut" /></div>
          <template v-if="sel.type !== 'client'">
            <div class="field span3"><label class="label">Compte de charge par défaut</label><CompteSelect v-model="sel.compteCharge" :types="['charge', 'actif']" vide="Défaut" /></div>
            <div class="field span3"><label class="label">IBAN</label><input type="text" v-model="sel.iban" class="mono" /></div>
          </template>
          <div class="field span-all"><label class="label">Notes</label><textarea v-model="sel.notes" rows="2"></textarea></div>
          <div class="span-all hint" v-if="!sel.npa || !sel.localite">NPA et localité sont requis pour faire figurer le débiteur sur la QR-facture.</div>
        </div>

        <template v-if="historique.length">
          <div class="panel-head" style="border-top:1px solid var(--line)"><h3>Historique</h3></div>
          <table class="table table-compact">
            <tbody>
              <tr v-for="h in historique.slice(0, 15)" :key="h.id" class="click" @click="h.lien()">
                <td class="w1 small muted">{{ h.type }}</td>
                <td class="mono w1">{{ h.numero || '—' }}</td>
                <td class="w1">{{ dateCH(h.date) }}</td>
                <td class="num">{{ chf(h.total) }}</td>
                <td class="w1"><StatutTag :statut="h.statut" /></td>
              </tr>
            </tbody>
          </table>
        </template>

        <div class="modal-foot">
          <button class="btn btn-ghost btn-danger" @click="supprimer">Supprimer</button>
        </div>
      </div>
    </div>

    <Modal v-if="imp" titre="Importer des contacts" taille="lg" @fermer="imp = null">
      <div class="grid g4">
        <div class="field">
          <label class="label">Importer comme</label>
          <select v-model="imp.type"><option value="client">Clients</option><option value="fournisseur">Fournisseurs</option></select>
        </div>
        <div class="field" v-for="[k, l] in CHAMPS" :key="k">
          <label class="label">{{ l }}</label>
          <select v-model="imp.mapping[k]">
            <option value="">— ignorer —</option>
            <option v-for="(c, i) in imp.colonnes" :key="i" :value="i">{{ c }}</option>
          </select>
        </div>
      </div>
      <div class="section-title">Aperçu ({{ imp.lignes.length }} lignes)</div>
      <div style="overflow-x:auto">
        <table class="table table-compact small">
          <thead><tr><th v-for="(c, i) in imp.colonnes" :key="i">{{ c }}</th></tr></thead>
          <tbody><tr v-for="(r, j) in imp.lignes.slice(0, 4)" :key="j"><td v-for="(c, i) in imp.colonnes" :key="i">{{ r[i] }}</td></tr></tbody>
        </table>
      </div>
      <template #pied>
        <button class="btn" @click="imp = null">Annuler</button>
        <button class="btn btn-primary" @click="importer">Importer</button>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.split { grid-template-columns: minmax(0, 1fr) 460px; }
</style>
