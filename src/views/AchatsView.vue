<script setup>
import { ref, computed, watch } from 'vue'
import { open } from '@tauri-apps/plugin-dialog'
import { state, ui, calculs, achatsIdx, contactsIdx, creerAchat, enregistrerAchat, supprimerAchat, contactDe, toast, naviguer, confirmer } from '../store.js'
import { chf, dateCH, today, uid, r2, addDays, nomContact, telechargerCSV } from '../lib/format.js'
import { formaterReference } from '../lib/qrbill.js'
import { ouvrirFichier } from '../lib/export.js'
import ContactPicker from '../components/ContactPicker.vue'
import CompteSelect from '../components/CompteSelect.vue'
import TvaSelect from '../components/TvaSelect.vue'
import StatutTag from '../components/StatutTag.vue'
import Modal from '../components/Modal.vue'
import Icon from '../components/Icon.vue'

const selId = ref(ui.params.id || null)
const sel = computed(() => achatsIdx.value.get(selId.value))
const calc = computed(() => calculs.value.get(selId.value))
const recherche = ref('')
const filtre = ref('tous')
const deverrouille = ref(false)
const verrouille = computed(() => sel.value && sel.value.statut !== 'brouillon' && !deverrouille.value)
watch(selId, () => { deverrouille.value = false })

const liste = computed(() => {
  const q = recherche.value.toLowerCase().trim()
  return state.achats
    .map((a) => ({ a, c: calculs.value.get(a.id), contact: contactDe(a) }))
    .filter(({ c }) => filtre.value === 'tous' || (filtre.value === 'ouverts' ? ['Ouvert', 'Partiel', 'En retard'].includes(c.statutAffiche) : c.statutAffiche === filtre.value))
    .filter(({ a, contact }) => !q || [a.numero, a.numeroFournisseur, a.titre, nomContact(contact)].join(' ').toLowerCase().includes(q))
    .sort((x, y) => y.a.date.localeCompare(x.a.date))
})
const totalOuvert = computed(() => liste.value.reduce((s, { a, c }) => s + (a.statut === 'enregistre' ? c.solde : 0), 0))

const nouveau = () => { selId.value = creerAchat().id }

watch(() => sel.value?.contactId, (id, ancien) => {
  if (!sel.value || sel.value.statut !== 'brouillon' || !id || id === ancien) return
  const f = contactsIdx.value.get(id)
  if (f?.compteCharge) sel.value.lignes.forEach((l) => { if (!l.libelle) l.compte = f.compteCharge })
  if (f?.delaiPaiement) sel.value.echeance = addDays(sel.value.date, f.delaiPaiement)
  if (f?.iban && !sel.value.iban) sel.value.iban = f.iban
})

const ajouterLigne = () => sel.value.lignes.push({
  id: uid(), libelle: '', montant: 0,
  compte: contactsIdx.value.get(sel.value.contactId)?.compteCharge || state.parametres.comptes.achats,
  codeTva: state.parametres.tva.assujetti ? state.parametres.tva.codeAchatDefaut : '',
})

const enregistrer = () => {
  if (!sel.value.contactId) return toast('Choisis un fournisseur.', 'erreur')
  if (!(calc.value.total > 0)) return toast('Le montant est nul.', 'erreur')
  enregistrerAchat(sel.value)
  deverrouille.value = false
  toast(`Facture fournisseur ${sel.value.numero} enregistrée.`)
}
const supprimer = async () => {
  const a = sel.value
  const nom = `${nomContact(contactDe(a)) || 'fournisseur inconnu'} — ${chf(calc.value.total)}`
  const ok = await confirmer(a.statut === 'brouillon'
    ? { titre: 'Supprimer ce brouillon ?', message: nom, bouton: 'Supprimer', danger: true }
    : {
        titre: `Supprimer ${a.numero} ?`,
        message: `${nom}. La suppression est définitive :`,
        details: ['ses écritures disparaissent du journal et du décompte TVA', 'les paiements bancaires liés redeviennent « à rapprocher »'],
        bouton: 'Supprimer définitivement', danger: true, motCle: 'SUPPRIMER',
      })
  if (!ok) return
  supprimerAchat(a)
  selId.value = null
}
const annuler = async () => {
  if (await confirmer({ titre: `Annuler ${sel.value.numero} ?`, message: 'La facture reste enregistrée mais n\'est plus comptabilisée. Tu pourras la rétablir.', bouton: 'Annuler la facture', danger: true })) sel.value.statut = 'annule'
}

const joindre = async () => {
  const f = await open({ multiple: false, filters: [{ name: 'Pièce', extensions: ['pdf', 'png', 'jpg', 'jpeg'] }] })
  if (f) sel.value.piece = f
}

// Paiement manuel (caisse, carte…)
const modalPaiement = ref(null)
const ouvrirPaiement = () => { modalPaiement.value = { date: today(), montant: calc.value.solde, compte: '1000' } }
const payer = () => {
  const p = modalPaiement.value
  if (!(p.montant > 0)) return
  sel.value.paiements.push({ id: uid(), date: p.date, montant: r2(p.montant), compte: p.compte })
  modalPaiement.value = null
}
const supprimerPaiement = async (p) => {
  if (p.source === 'banque') return naviguer('banque', { transaction: p.transactionId })
  const i = sel.value.paiements.findIndex((x) => x.id === p.id)
  if (i < 0) return
  if (await confirmer({ titre: 'Supprimer ce paiement ?', message: `Paiement de ${chf(p.montant)} du ${dateCH(p.date)}.`, bouton: 'Supprimer', danger: true })) sel.value.paiements.splice(i, 1)
}

const exporter = () => telechargerCSV('achats.csv', [
  ['Numéro', 'N° fournisseur', 'Date', 'Échéance', 'Fournisseur', 'Total', 'TVA', 'Solde', 'Statut'],
  ...liste.value.map(({ a, c, contact }) => [a.numero || '', a.numeroFournisseur, dateCH(a.date), dateCH(a.echeance), nomContact(contact), c.total.toFixed(2), c.totalTVA.toFixed(2), c.solde.toFixed(2), c.statutAffiche]),
])
</script>

<template>
  <div class="page page-wide">
    <div class="page-head">
      <div>
        <h1>Achats</h1>
        <div class="sub">Factures fournisseurs · {{ chf(totalOuvert) }} ouvert</div>
      </div>
      <div class="actions">
        <button class="btn" @click="exporter"><Icon name="download" :size="14" /> CSV</button>
        <button class="btn btn-primary" @click="nouveau"><Icon name="plus" :size="14" /> Facture fournisseur</button>
      </div>
    </div>

    <div class="split" :style="sel ? '' : 'grid-template-columns:1fr'">
      <div>
        <div class="toolbar">
          <input v-model="recherche" type="search" placeholder="Fournisseur, numéro…" />
          <div class="seg">
            <button v-for="[id, l] in [['tous', 'Toutes'], ['ouverts', 'À payer'], ['En retard', 'En retard'], ['Payé', 'Payées'], ['Brouillon', 'Brouillons']]" :key="id" :class="{ active: filtre === id }" @click="filtre = id">{{ l }}</button>
          </div>
        </div>
        <div class="panel">
          <table class="table" v-if="liste.length">
            <thead><tr><th>Numéro</th><th>Date</th><th>Fournisseur</th><th>Échéance</th><th class="num">Total</th><th class="num">Solde</th><th>Statut</th></tr></thead>
            <tbody>
              <tr v-for="{ a, c, contact } in liste" :key="a.id" class="click" :class="{ sel: a.id === selId }" @click="selId = a.id">
                <td class="mono w1">{{ a.numero || '—' }}</td>
                <td class="w1">{{ dateCH(a.date) }}</td>
                <td class="ellipsis reste" :title="nomContact(contact)">{{ nomContact(contact) || '—' }} <span class="muted small">{{ a.numeroFournisseur }}</span></td>
                <td class="w1" :class="{ neg: c.statutAffiche === 'En retard' }">{{ dateCH(a.echeance) }}</td>
                <td class="num">{{ chf(c.total) }}</td>
                <td class="num">{{ a.statut === 'enregistre' ? chf(c.solde) : '' }}</td>
                <td class="w1"><StatutTag :statut="c.statutAffiche" /></td>
              </tr>
            </tbody>
          </table>
          <div v-else class="empty">Aucune facture fournisseur.</div>
        </div>
      </div>

      <!-- Éditeur -->
      <div v-if="sel" class="panel sticky" style="width:auto">
        <div class="panel-head">
          <h2>{{ sel.numero || 'Nouvelle facture' }} <StatutTag :statut="calc.statutAffiche" style="margin-left:6px" /></h2>
          <button class="btn btn-ghost btn-icon" @click="selId = null"><Icon name="x" :size="14" /></button>
        </div>
        <div class="panel-body grid g2">
          <div class="field span2"><label class="label">Fournisseur</label><ContactPicker v-model="sel.contactId" type="fournisseur" :disabled="verrouille" /></div>
          <div class="field"><label class="label">N° de facture fournisseur</label><input type="text" v-model="sel.numeroFournisseur" :disabled="verrouille" /></div>
          <div class="field"><label class="label">Objet</label><input type="text" v-model="sel.titre" :disabled="verrouille" /></div>
          <div class="field"><label class="label">Date facture</label><input type="date" v-model="sel.date" :disabled="verrouille" /></div>
          <div class="field"><label class="label">Échéance</label><input type="date" v-model="sel.echeance" :disabled="verrouille" /></div>
          <div class="field span2"><label class="label">Référence de paiement (QR / RF)</label><input type="text" v-model="sel.reference" class="mono" :disabled="verrouille" placeholder="Pour le rapprochement automatique" /></div>
          <div class="field span2"><label class="label">IBAN du fournisseur</label><input type="text" v-model="sel.iban" class="mono" :disabled="verrouille" /></div>
        </div>

        <div style="padding:0 14px">
          <div class="section-title" style="margin-top:0">Ventilation (montants TVA incluse)</div>
          <div v-for="(l, i) in sel.lignes" :key="l.id" class="ligne-achat">
            <input type="text" v-model="l.libelle" placeholder="Libellé" :disabled="verrouille" class="span-all" />
            <CompteSelect v-model="l.compte" :types="['charge', 'actif']" :disabled="verrouille" />
            <TvaSelect v-model="l.codeTva" :types="['achat', 'invest']" court :disabled="verrouille" />
            <input type="number" v-model.number="l.montant" step="0.01" :disabled="verrouille" />
            <button v-if="!verrouille && sel.lignes.length > 1" class="btn btn-ghost btn-icon" @click="sel.lignes.splice(i, 1)"><Icon name="x" :size="13" /></button>
          </div>
          <button v-if="!verrouille" class="btn btn-sm" @click="ajouterLigne"><Icon name="plus" :size="13" /> Ligne</button>
        </div>

        <div class="panel-body">
          <dl class="kv">
            <dt>Hors TVA</dt><dd>{{ chf(calc.totalHT) }}</dd>
            <dt>Impôt préalable</dt><dd>{{ chf(calc.totalTVA) }}</dd>
            <dt class="strong" style="color:var(--ink)">Total</dt><dd class="strong">{{ chf(calc.total) }}</dd>
            <template v-if="sel.statut === 'enregistre'">
              <dt>Payé</dt><dd>{{ chf(calc.paye) }}</dd>
              <dt class="strong" style="color:var(--ink)">Solde</dt><dd class="strong">{{ chf(calc.solde) }}</dd>
            </template>
          </dl>
          <div v-if="sel.reference" class="mono small muted" style="margin-top:8px">{{ formaterReference(sel.reference) }}</div>
        </div>

        <table class="table table-compact" v-if="calc.paiements.length">
          <tbody>
            <tr v-for="p in calc.paiements" :key="p.id">
              <td class="w1">{{ dateCH(p.date) }}</td>
              <td class="small">{{ p.source === 'banque' ? 'Banque' : p.compte }}</td>
              <td class="num">{{ chf(p.montant) }}</td>
              <td class="w1"><button class="btn btn-ghost btn-icon" @click="supprimerPaiement(p)"><Icon :name="p.source === 'banque' ? 'link' : 'x'" :size="13" /></button></td>
            </tr>
          </tbody>
        </table>

        <div class="panel-body" style="border-top:1px solid var(--line); display:flex; gap:6px; flex-wrap:wrap; align-items:center">
          <button class="btn btn-sm" @click="joindre"><Icon name="folder" :size="13" /> {{ sel.piece ? 'Changer la pièce' : 'Joindre la pièce' }}</button>
          <button v-if="sel.piece" class="btn btn-sm" @click="ouvrirFichier(sel.piece)" :title="sel.piece"><Icon name="eye" :size="13" /> Ouvrir</button>
        </div>

        <div class="modal-foot">
          <template v-if="sel.statut === 'brouillon'">
            <button class="btn btn-ghost btn-danger" @click="supprimer">Supprimer</button>
            <span class="spacer"></span>
            <button class="btn btn-primary" @click="enregistrer"><Icon name="check" :size="14" /> Enregistrer</button>
          </template>
          <template v-else-if="sel.statut === 'enregistre'">
            <button class="btn btn-ghost btn-danger" @click="supprimer">Supprimer</button>
            <button class="btn btn-ghost" @click="annuler">Annuler</button>
            <button v-if="!deverrouille" class="btn btn-ghost" @click="deverrouille = true">Modifier</button>
            <button v-else class="btn" @click="deverrouille = false">Terminer</button>
            <span class="spacer"></span>
            <button class="btn btn-primary" @click="ouvrirPaiement" :disabled="calc.solde <= 0">Paiement</button>
          </template>
          <template v-else>
            <button class="btn btn-ghost btn-danger" @click="supprimer">Supprimer</button>
            <span class="spacer"></span>
            <button class="btn" @click="sel.statut = 'enregistre'">Rétablir</button>
          </template>
        </div>
      </div>
    </div>

    <Modal v-if="modalPaiement" titre="Paiement hors banque" @fermer="modalPaiement = null">
      <div class="grid g2">
        <div class="field"><label class="label">Date</label><input type="date" v-model="modalPaiement.date" /></div>
        <div class="field"><label class="label">Montant</label><input type="number" v-model.number="modalPaiement.montant" step="0.01" /></div>
        <div class="field span2"><label class="label">Payé depuis</label><CompteSelect v-model="modalPaiement.compte" :types="['actif', 'passif']" /></div>
      </div>
      <p class="hint" style="margin-top:12px">Les paiements par la banque se rapprochent depuis l'onglet Banque.</p>
      <template #pied>
        <button class="btn" @click="modalPaiement = null">Annuler</button>
        <button class="btn btn-primary" @click="payer">Enregistrer</button>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.split { grid-template-columns: minmax(0, 1fr) 440px; }
.ligne-achat { display: grid; grid-template-columns: 1fr 96px 100px 26px; gap: 4px; margin-bottom: 8px; padding-bottom: 8px; border-bottom: 1px solid var(--line-2); }
.ligne-achat .span-all { grid-column: 1 / -1; }
</style>
