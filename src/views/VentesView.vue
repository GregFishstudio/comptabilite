<script setup>
import { ref, computed } from 'vue'
import { state, ui, calculs, naviguer, creerDocument, contactDe, supprimerDocuments, toast, confirmer } from '../store.js'
import { chf, dateCH, nomContact, telechargerCSV } from '../lib/format.js'
import StatutTag from '../components/StatutTag.vue'
import Icon from '../components/Icon.vue'

const onglet = ref(ui.params.onglet || 'facture')
const recherche = ref('')
const filtre = ref(ui.params.filtre || 'tous')
const annee = ref('')

const ONGLETS = [['devis', 'Devis'], ['facture', 'Factures'], ['avoir', 'Avoirs']]
const FILTRES = {
  devis: [['tous', 'Tous'], ['Brouillon', 'Brouillons'], ['Envoyé', 'Envoyés'], ['Accepté', 'Acceptés'], ['Facturé', 'Facturés'], ['Refusé', 'Refusés']],
  facture: [['tous', 'Toutes'], ['ouvertes', 'Ouvertes'], ['En retard', 'En retard'], ['Payé', 'Payées'], ['Brouillon', 'Brouillons'], ['Annulé', 'Annulées']],
  avoir: [['tous', 'Tous'], ['Ouvert', 'Ouverts'], ['Soldé', 'Soldés'], ['Brouillon', 'Brouillons']],
}

const annees = computed(() => [...new Set(state.documents.map((d) => d.date.slice(0, 4)))].sort().reverse())
const compte = (t) => state.documents.filter((d) => d.type === t).length

const liste = computed(() => {
  const q = recherche.value.toLowerCase().trim()
  return state.documents
    .filter((d) => d.type === onglet.value)
    .filter((d) => !annee.value || d.date.startsWith(annee.value))
    .map((d) => ({ d, c: calculs.value.get(d.id), contact: contactDe(d) }))
    .filter(({ c }) => {
      if (filtre.value === 'tous') return true
      if (filtre.value === 'ouvertes') return ['Ouvert', 'Partiel', 'En retard'].includes(c.statutAffiche)
      return c.statutAffiche === filtre.value
    })
    .filter(({ d, contact }) => !q || [d.numero, d.titre, nomContact(contact), contact?.localite].join(' ').toLowerCase().includes(q))
    .sort((a, b) => (b.d.date + (b.d.numero || 'z')).localeCompare(a.d.date + (a.d.numero || 'z')))
})

const totaux = computed(() => liste.value.reduce((t, { c }) => ({ total: t.total + c.total, solde: t.solde + (c.statutAffiche === 'Brouillon' || c.statutAffiche === 'Annulé' ? 0 : c.solde) }), { total: 0, solde: 0 }))

const nouveau = () => naviguer('document', { id: creerDocument(onglet.value).id })
const changerOnglet = (o) => { onglet.value = o; filtre.value = 'tous'; selection.value = new Set() }

// ── Sélection multiple ──
const selection = ref(new Set())
const tousCoches = computed(() => liste.value.length > 0 && liste.value.every(({ d }) => selection.value.has(d.id)))
const basculer = (id) => { const s = new Set(selection.value); s.has(id) ? s.delete(id) : s.add(id); selection.value = s }
const basculerTous = () => { selection.value = tousCoches.value ? new Set() : new Set(liste.value.map(({ d }) => d.id)) }
const supprimerSelection = async () => {
  const ids = [...selection.value]
  const docs = state.documents.filter((d) => ids.includes(d.id))
  const emis = docs.filter((d) => d.statut !== 'brouillon')
  const apercu = docs.slice(0, 6).map((d) => `${d.numero || 'Brouillon'} — ${nomContact(contactDe(d)) || 'sans client'} — ${chf(calculs.value.get(d.id).total)}`)
  if (docs.length > 6) apercu.push(`… et ${docs.length - 6} autre(s)`)
  const ok = await confirmer({
    titre: `Supprimer ${ids.length} document(s) ?`,
    message: emis.length
      ? `${emis.length} document(s) émis : leurs écritures disparaissent du journal et de la TVA, et les paiements bancaires liés redeviennent « à rapprocher ». La suppression est définitive.`
      : 'Les brouillons sélectionnés seront supprimés définitivement.',
    details: apercu,
    bouton: `Supprimer ${ids.length} document(s)`,
    danger: true,
    motCle: emis.length || ids.length > 1 ? 'SUPPRIMER' : undefined,
  })
  if (!ok) return
  supprimerDocuments(ids)
  selection.value = new Set()
  toast(`${ids.length} document(s) supprimé(s).`)
}

const exporter = () => {
  telechargerCSV(`${onglet.value}s.csv`, [
    ['Numéro', 'Date', 'Échéance', 'Client', 'Titre', 'Total HT', 'TVA', 'Total', 'Solde', 'Statut'],
    ...liste.value.map(({ d, c, contact }) => [d.numero || '', dateCH(d.date), dateCH(d.echeance), nomContact(contact), d.titre, c.totalHT.toFixed(2), c.totalTVA.toFixed(2), c.total.toFixed(2), c.solde.toFixed(2), c.statutAffiche]),
  ])
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>Ventes</h1>
        <div class="sub">Devis, factures et avoirs</div>
      </div>
      <div class="actions">
        <button class="btn" @click="exporter"><Icon name="download" :size="14" /> CSV</button>
        <button class="btn btn-primary" @click="nouveau"><Icon name="plus" :size="14" /> {{ { devis: 'Nouveau devis', facture: 'Nouvelle facture', avoir: 'Nouvel avoir' }[onglet] }}</button>
      </div>
    </div>

    <div class="tabs">
      <button v-for="[id, l] in ONGLETS" :key="id" class="tab" :class="{ active: onglet === id }" @click="changerOnglet(id)">
        {{ l }}<span class="count">{{ compte(id) }}</span>
      </button>
    </div>

    <div class="toolbar">
      <input v-model="recherche" type="search" placeholder="Numéro, client, titre…" />
      <div class="seg">
        <button v-for="[id, l] in FILTRES[onglet]" :key="id" :class="{ active: filtre === id }" @click="filtre = id">{{ l }}</button>
      </div>
      <button v-if="selection.size" class="btn btn-danger" @click="supprimerSelection"><Icon name="trash" :size="14" /> Supprimer la sélection ({{ selection.size }})</button>
      <select v-model="annee" style="width:110px">
        <option value="">Toutes années</option>
        <option v-for="a in annees" :key="a" :value="a">{{ a }}</option>
      </select>
    </div>

    <div class="panel">
      <table class="table" v-if="liste.length">
        <thead>
          <tr>
            <th class="w1"><input type="checkbox" :checked="tousCoches" @change="basculerTous" /></th>
            <th>Numéro</th><th>Date</th><th>Client</th><th>Titre</th>
            <th>{{ onglet === 'devis' ? 'Validité' : 'Échéance' }}</th>
            <th class="num">Total</th>
            <th class="num" v-if="onglet !== 'devis'">Solde</th>
            <th>Statut</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="{ d, c, contact } in liste" :key="d.id" class="click" @click="naviguer('document', { id: d.id })">
            <td class="w1" @click.stop><input type="checkbox" :checked="selection.has(d.id)" @change="basculer(d.id)" /></td>
            <td class="mono w1">{{ d.numero || '—' }}</td>
            <td class="w1">{{ dateCH(d.date) }}</td>
            <td class="ellipsis" style="max-width:0; width:45%" :title="nomContact(contact)">{{ nomContact(contact) || '—' }}</td>
            <td class="ellipsis muted" style="max-width:0; width:50%" :title="d.titre">{{ d.titre }}</td>
            <td class="w1" :class="{ neg: c.statutAffiche === 'En retard' }">{{ dateCH(d.echeance) }}</td>
            <td class="num">{{ chf(c.total) }}</td>
            <td class="num" v-if="onglet !== 'devis'">{{ c.statutAffiche === 'Brouillon' ? '' : chf(c.solde) }}</td>
            <td class="w1"><StatutTag :statut="c.statutAffiche" /></td>
          </tr>
        </tbody>
        <tfoot>
          <tr>
            <td colspan="6">{{ liste.length }} document(s)</td>
            <td class="num">{{ chf(totaux.total) }}</td>
            <td class="num" v-if="onglet !== 'devis'">{{ chf(totaux.solde) }}</td>
            <td></td>
          </tr>
        </tfoot>
      </table>
      <div v-else class="empty">Aucun document.</div>
    </div>
  </div>
</template>
