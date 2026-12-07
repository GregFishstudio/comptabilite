<script setup>
import { ref, computed } from 'vue'
import { state, toast, confirmer } from '../store.js'
import { uid, chf, today } from '../lib/format.js'
import { supplementVacances } from '../lib/personnel.js'
import Icon from './Icon.vue'

const selId = ref(null)
const sel = computed(() => state.employes.find((e) => e.id === selId.value))
const voirAnciens = ref(false)
const liste = computed(() => state.employes
  .filter((e) => voirAnciens.value || e.actif !== false)
  .sort((a, b) => (a.nom + a.prenom).localeCompare(b.nom + b.prenom)))

const nouveau = () => {
  const e = {
    id: uid(), numero: String(state.employes.length + 1).padStart(3, '0'), actif: true,
    prenom: '', nom: '', avs: '', dateNaissance: '', rue: '', numeroRue: '', npa: '', localite: '', email: '', telephone: '', iban: '',
    entree: today(), sortie: '', fonction: '',
    typeSalaire: 'mensuel', salaireMensuel: 0, tauxHoraire: 0, tauxActivite: 100, treizieme: 'non', vacancesSemaines: 4,
    aanp: true, lppEmploye: 0, lppEmployeur: 0, impotSource: 0, allocations: 0,
  }
  state.employes.push(e)
  selId.value = e.id
}

const supprimer = async () => {
  const e = sel.value
  const utilise = state.pointages.some((p) => p.employeId === e.id) || state.fichesSalaire.some((f) => f.employeId === e.id)
  if (utilise) {
    if (await confirmer({ titre: `${e.prenom} ${e.nom} a un historique`, message: 'Ses heures ou fiches de salaire existent : il ne peut pas être supprimé. Le marquer comme ayant quitté l\'entreprise ?', bouton: 'Marquer comme sorti' })) {
      e.actif = false; e.sortie = e.sortie || today(); selId.value = null
    }
    return
  }
  if (!(await confirmer({ titre: `Supprimer ${`${e.prenom} ${e.nom}`.trim() || 'cet employé'} ?`, message: 'L\'employé sera supprimé définitivement.', bouton: 'Supprimer', danger: true }))) return
  state.employes = state.employes.filter((x) => x.id !== e.id)
  selId.value = null
  toast('Employé supprimé.')
}
</script>

<template>
  <div class="split" :style="sel ? '' : 'grid-template-columns:1fr'">
    <div>
      <div class="toolbar">
        <button class="btn btn-primary" @click="nouveau"><Icon name="plus" :size="14" /> Employé</button>
        <label class="check small"><input type="checkbox" v-model="voirAnciens" /> Afficher les anciens employés</label>
      </div>
      <div class="panel">
        <table class="table" v-if="liste.length">
          <thead><tr><th>N°</th><th>Nom</th><th>Fonction</th><th class="num">Activité</th><th>Salaire</th><th>Entrée</th></tr></thead>
          <tbody>
            <tr v-for="e in liste" :key="e.id" class="click" :class="{ sel: e.id === selId }" @click="selId = e.id">
              <td class="mono w1">{{ e.numero }}</td>
              <td class="strong">{{ e.prenom }} {{ e.nom }} <span v-if="e.actif === false" class="tag tag-annule">sorti</span></td>
              <td class="muted">{{ e.fonction }}</td>
              <td class="num">{{ e.tauxActivite }} %</td>
              <td>{{ e.typeSalaire === 'horaire' ? chf(e.tauxHoraire) + ' / h' : chf(e.salaireMensuel) + ' / mois' }}</td>
              <td class="w1">{{ e.entree }}</td>
            </tr>
          </tbody>
        </table>
        <div v-else class="empty">Aucun employé. Ajoute-en un pour utiliser la pointeuse et les salaires.</div>
      </div>
    </div>

    <div v-if="sel" class="panel sticky">
      <div class="panel-head">
        <h2>{{ sel.prenom || sel.nom ? `${sel.prenom} ${sel.nom}` : 'Nouvel employé' }}</h2>
        <button class="btn btn-ghost btn-icon" @click="selId = null"><Icon name="x" :size="14" /></button>
      </div>
      <div class="panel-body grid g6">
        <div class="field span3"><label class="label">Prénom</label><input type="text" v-model="sel.prenom" /></div>
        <div class="field span3"><label class="label">Nom</label><input type="text" v-model="sel.nom" /></div>
        <div class="field span3"><label class="label">N° AVS</label><input type="text" v-model="sel.avs" placeholder="756.XXXX.XXXX.XX" class="mono" /></div>
        <div class="field span3"><label class="label">Date de naissance</label><input type="date" v-model="sel.dateNaissance" /></div>
        <div class="field" style="grid-column:span 5"><label class="label">Rue</label><input type="text" v-model="sel.rue" /></div>
        <div class="field"><label class="label">N°</label><input type="text" v-model="sel.numeroRue" /></div>
        <div class="field span2"><label class="label">NPA</label><input type="text" v-model="sel.npa" /></div>
        <div class="field" style="grid-column:span 4"><label class="label">Localité</label><input type="text" v-model="sel.localite" /></div>
        <div class="field span3"><label class="label">E-mail</label><input type="email" v-model="sel.email" /></div>
        <div class="field span3"><label class="label">IBAN (versement)</label><input type="text" v-model="sel.iban" class="mono" /></div>
        <div class="field span2"><label class="label">Fonction</label><input type="text" v-model="sel.fonction" /></div>
        <div class="field span2"><label class="label">Entrée</label><input type="date" v-model="sel.entree" /></div>
        <div class="field span2"><label class="label">Sortie</label><input type="date" v-model="sel.sortie" /></div>

        <div class="span-all section-title" style="margin:6px 0 0">Contrat</div>
        <div class="field span3">
          <label class="label">Type de salaire</label>
          <div class="seg">
            <button :class="{ active: sel.typeSalaire === 'mensuel' }" @click="sel.typeSalaire = 'mensuel'">Mensuel</button>
            <button :class="{ active: sel.typeSalaire === 'horaire' }" @click="sel.typeSalaire = 'horaire'">Horaire</button>
          </div>
        </div>
        <div class="field span3"><label class="label">Taux d'activité (%)</label><input type="number" v-model.number="sel.tauxActivite" min="1" max="100" /></div>
        <template v-if="sel.typeSalaire === 'mensuel'">
          <div class="field span3"><label class="label">Salaire mensuel brut</label><input type="number" step="0.05" v-model.number="sel.salaireMensuel" /></div>
          <div class="field span3">
            <label class="label">13e salaire</label>
            <select v-model="sel.treizieme"><option value="non">Non</option><option value="mensuel">Versé chaque mois (1/12)</option><option value="decembre">Versé en décembre</option></select>
          </div>
        </template>
        <div v-else class="field span3"><label class="label">Taux horaire brut</label><input type="number" step="0.05" v-model.number="sel.tauxHoraire" /></div>
        <div class="field span3">
          <label class="label">Vacances (semaines / an)</label>
          <input type="number" v-model.number="sel.vacancesSemaines" min="4" max="8" />
          <span v-if="sel.typeSalaire === 'horaire'" class="hint">Indemnité vacances : {{ supplementVacances(sel) }} %</span>
        </div>

        <div class="span-all section-title" style="margin:6px 0 0">Assurances et retenues propres à l'employé</div>
        <div class="field span3"><label class="label">LPP employé (CHF / mois)</label><input type="number" step="0.05" v-model.number="sel.lppEmploye" /></div>
        <div class="field span3"><label class="label">LPP employeur (CHF / mois)</label><input type="number" step="0.05" v-model.number="sel.lppEmployeur" /></div>
        <div class="field span3"><label class="label">Impôt à la source (%)</label><input type="number" step="0.01" v-model.number="sel.impotSource" /><span class="hint">0 si non soumis. Taux selon le barème cantonal.</span></div>
        <div class="field span3"><label class="label">Allocations familiales (CHF / mois)</label><input type="number" step="0.05" v-model.number="sel.allocations" /></div>
        <div class="field span-all"><label class="check"><input type="checkbox" v-model="sel.aanp" /> Soumis à l'assurance accidents non professionnels (dès 8 h / semaine)</label></div>
      </div>
      <div class="modal-foot">
        <button class="btn btn-ghost btn-danger" @click="supprimer">Supprimer</button>
        <span class="spacer"></span>
        <label class="check small"><input type="checkbox" :checked="sel.actif !== false" @change="sel.actif = $event.target.checked" /> Actif</label>
      </div>
    </div>
  </div>
</template>

<style scoped>
.split { grid-template-columns: minmax(0, 1fr) 500px; }
</style>
