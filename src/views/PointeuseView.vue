<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { state, ui, toast, confirmer } from '../store.js'
import {
  TYPES_TEMPS, TYPES_ABSENCE, dureePointage, formatDuree, pointageEnCours, pointer, syntheseTemps, cibleJour, droitVacancesAnnuel, heureActuelle,
} from '../lib/personnel.js'
import { today, addDays, dateCH, uid, telechargerCSV } from '../lib/format.js'
import Employes from '../components/Employes.vue'
import Icon from '../components/Icon.vue'

const onglet = ref(ui.params.onglet || (state.employes.length ? 'pointeuse' : 'employes'))
const ONGLETS = [['pointeuse', 'Pointeuse'], ['feuille', 'Feuille de temps'], ['soldes', 'Soldes'], ['employes', 'Employés']]
const actifs = computed(() => state.employes.filter((e) => e.actif !== false))
const nomEmp = (e) => `${e.prenom} ${e.nom}`.trim()
const LIB_TYPE = Object.fromEntries(TYPES_TEMPS)

// Horloge (rafraîchit les durées en cours)
const tic = ref(0)
const maintenant = ref(heureActuelle())
let timer
onMounted(() => { timer = setInterval(() => { tic.value++; maintenant.value = heureActuelle() }, 20000) })
onUnmounted(() => clearInterval(timer))

// ── Pointeuse en direct ─────────────────────────────
const duJour = (e) => { void tic.value; return state.pointages.filter((p) => p.employeId === e.id && p.date === today()) }
const totalJour = (e) => duJour(e).reduce((s, p) => s + dureePointage(p, e), 0)
const basculer = (e) => {
  const r = pointer(e.id)
  toast(`${nomEmp(e)} : ${r === 'arrivee' ? 'arrivée' : 'départ'} à ${heureActuelle()}`)
}

// ── Feuille de temps (semaine) ──────────────────────
const lundi = (iso) => { const d = new Date(iso + 'T12:00:00'); return addDays(iso, -((d.getDay() || 7) - 1)) }
const empId = ref(actifs.value[0]?.id || '')
const emp = computed(() => state.employes.find((e) => e.id === empId.value))
const debutSemaine = ref(lundi(today()))
const joursSemaine = computed(() => Array.from({ length: 7 }, (_, i) => addDays(debutSemaine.value, i)))
const NOMS_JOURS = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche']
const pointagesJour = (d) => state.pointages.filter((p) => p.employeId === empId.value && p.date === d).sort((a, b) => (a.debut || '').localeCompare(b.debut || ''))
const totalDuJour = (d) => { void tic.value; return pointagesJour(d).reduce((s, p) => s + dureePointage(p, emp.value), 0) }
const cibleDuJour = (d, i) => (i < 5 && (!emp.value?.entree || d >= emp.value.entree) ? cibleJour(emp.value) : 0)
const semaine = computed(() => { void tic.value; return emp.value ? syntheseTemps(emp.value, debutSemaine.value, addDays(debutSemaine.value, 6)) : null })

const ajouter = (date, type = 'travail') => {
  state.pointages.push({ id: uid(), employeId: empId.value, date, debut: type === 'travail' ? '08:00' : '', fin: type === 'travail' ? '12:00' : '', pause: 0, type, jours: 1, remarque: '' })
}
const supprimerPointage = async (p) => {
  if (!(await confirmer({ titre: 'Supprimer ce pointage ?', message: `${dateCH(p.date)} — ${LIB_TYPE[p.type]}${p.debut ? ` ${p.debut}–${p.fin || '…'}` : ''}`, bouton: 'Supprimer', danger: true }))) return
  state.pointages = state.pointages.filter((x) => x.id !== p.id)
}

// Saisie rapide d'absence sur plusieurs jours
const absence = ref(null)
const ouvrirAbsence = () => { absence.value = { type: 'vacances', du: today(), au: today(), demi: false } }
const enregistrerAbsence = () => {
  const a = absence.value
  let n = 0
  for (let d = a.du; d <= a.au; d = addDays(d, 1)) {
    const j = new Date(d + 'T12:00:00').getDay()
    if (j === 0 || j === 6) continue
    state.pointages.push({ id: uid(), employeId: empId.value, date: d, debut: '', fin: '', pause: 0, type: a.type, jours: a.demi ? 0.5 : 1, remarque: '' })
    n++
  }
  absence.value = null
  toast(`${n} jour(s) de ${LIB_TYPE[a.type].toLowerCase()} saisi(s).`)
}

// ── Soldes annuels ──────────────────────────────────
const annee = ref(today().slice(0, 4))
const soldes = computed(() => { void tic.value; return actifs.value.map((e) => {
  const fin = annee.value === today().slice(0, 4) ? today() : `${annee.value}-12-31`
  return { e, s: syntheseTemps(e, `${annee.value}-01-01`, fin), droit: droitVacancesAnnuel(e) }
}) })

const exporter = () => {
  const du = `${annee.value}-01-01`, au = `${annee.value}-12-31`
  telechargerCSV(`pointages_${annee.value}.csv`, [
    ['Employé', 'Date', 'Type', 'Début', 'Fin', 'Pause (min)', 'Jours', 'Durée (h)', 'Remarque'],
    ...state.pointages.filter((p) => p.date >= du && p.date <= au).sort((a, b) => a.date.localeCompare(b.date)).map((p) => {
      const e = state.employes.find((x) => x.id === p.employeId)
      return [e ? nomEmp(e) : '', dateCH(p.date), LIB_TYPE[p.type], p.debut, p.fin, p.pause || 0, TYPES_ABSENCE.has(p.type) ? p.jours : '', (dureePointage(p, e) / 60).toFixed(2), p.remarque]
    }),
  ])
}
</script>

<template>
  <div class="page page-wide">
    <div class="page-head">
      <div>
        <h1>Pointeuse</h1>
        <div class="sub">{{ dateCH(today()) }} · {{ maintenant }}</div>
      </div>
      <div class="actions">
        <button class="btn" @click="exporter"><Icon name="download" :size="14" /> CSV {{ annee }}</button>
      </div>
    </div>

    <div class="tabs">
      <button v-for="[id, l] in ONGLETS" :key="id" class="tab" :class="{ active: onglet === id }" @click="onglet = id">{{ l }}</button>
    </div>

    <!-- ═══ Pointeuse en direct ═══ -->
    <template v-if="onglet === 'pointeuse'">
      <div v-if="!actifs.length" class="panel"><div class="empty">Aucun employé. <a href="#" @click.prevent="onglet = 'employes'">Ajouter un employé</a></div></div>
      <div class="cartes">
        <div v-for="e in actifs" :key="e.id" class="carte" :class="{ present: pointageEnCours(e.id) }">
          <div class="carte-tete">
            <div class="avatar">{{ (e.prenom[0] || '') + (e.nom[0] || '') }}</div>
            <div style="min-width:0">
              <div class="strong ellipsis">{{ nomEmp(e) }}</div>
              <div class="small muted">
                <template v-if="pointageEnCours(e.id)">Présent depuis {{ pointageEnCours(e.id).debut }}</template>
                <template v-else>Absent</template>
              </div>
            </div>
          </div>
          <div class="carte-temps">
            <div><div class="kpi-label">Aujourd'hui</div><div class="kpi-val">{{ formatDuree(totalJour(e)) }}</div></div>
            <div class="right"><div class="kpi-label">Objectif</div><div class="kpi-val muted">{{ formatDuree(cibleJour(e)) }}</div></div>
          </div>
          <button class="btn bouton-pointer" :class="pointageEnCours(e.id) ? 'btn-dark' : 'btn-primary'" @click="basculer(e)">
            {{ pointageEnCours(e.id) ? 'Pointer le départ' : 'Pointer l\'arrivée' }}
          </button>
          <div class="small muted journal-jour">
            <span v-for="p in duJour(e)" :key="p.id">{{ p.type === 'travail' ? `${p.debut}–${p.fin || '…'}` : LIB_TYPE[p.type] }}</span>
          </div>
        </div>
      </div>
    </template>

    <!-- ═══ Feuille de temps ═══ -->
    <template v-if="onglet === 'feuille'">
      <div class="toolbar">
        <select v-model="empId" style="width:240px">
          <option v-for="e in state.employes" :key="e.id" :value="e.id">{{ nomEmp(e) }}{{ e.actif === false ? ' (sorti)' : '' }}</option>
        </select>
        <div class="seg">
          <button @click="debutSemaine = addDays(debutSemaine, -7)">‹</button>
          <button @click="debutSemaine = lundi(today())">Cette semaine</button>
          <button @click="debutSemaine = addDays(debutSemaine, 7)">›</button>
        </div>
        <span class="muted">Semaine du {{ dateCH(debutSemaine) }} au {{ dateCH(addDays(debutSemaine, 6)) }}</span>
        <span class="spacer"></span>
        <button class="btn" @click="ouvrirAbsence" :disabled="!emp">Saisir une absence</button>
      </div>

      <div v-if="emp" class="panel">
        <table class="table table-edit">
          <thead><tr><th style="width:150px">Jour</th><th>Pointages</th><th class="num" style="width:90px">Total</th><th class="num" style="width:90px">Objectif</th><th class="num" style="width:90px">Écart</th></tr></thead>
          <tbody>
            <tr v-for="(d, i) in joursSemaine" :key="d" :class="{ weekend: i >= 5, aujourdhui: d === today() }">
              <td style="vertical-align:top; padding:10px 12px"><div class="strong">{{ NOMS_JOURS[i] }}</div><div class="small muted">{{ dateCH(d) }}</div></td>
              <td>
                <div v-for="p in pointagesJour(d)" :key="p.id" class="pointage">
                  <select v-model="p.type" style="width:130px"><option v-for="[v, l] in TYPES_TEMPS" :key="v" :value="v">{{ l }}</option></select>
                  <template v-if="p.type === 'travail'">
                    <input type="time" v-model="p.debut" style="width:100px" />
                    <span class="muted">→</span>
                    <input type="time" v-model="p.fin" style="width:100px" />
                    <span class="small muted">pause</span>
                    <input type="number" v-model.number="p.pause" min="0" step="5" style="width:70px" title="Pause en minutes" />
                  </template>
                  <select v-else v-model.number="p.jours" style="width:130px"><option :value="1">Journée</option><option :value="0.5">Demi-journée</option></select>
                  <input type="text" v-model="p.remarque" placeholder="Remarque" style="flex:1; min-width:100px" />
                  <span class="num small" style="width:48px">{{ formatDuree(dureePointage(p, emp)) }}</span>
                  <button class="btn btn-ghost btn-icon" @click="supprimerPointage(p)"><Icon name="x" :size="13" /></button>
                </div>
                <button class="btn btn-sm btn-ghost" @click="ajouter(d)"><Icon name="plus" :size="12" /> Ajouter</button>
              </td>
              <td class="num strong" style="vertical-align:top; padding-top:12px">{{ totalDuJour(d) ? formatDuree(totalDuJour(d)) : '' }}</td>
              <td class="num muted" style="vertical-align:top; padding-top:12px">{{ cibleDuJour(d, i) ? formatDuree(cibleDuJour(d, i)) : '' }}</td>
              <td class="num" style="vertical-align:top; padding-top:12px" :class="{ neg: totalDuJour(d) - cibleDuJour(d, i) < 0 }">
                {{ totalDuJour(d) || cibleDuJour(d, i) ? formatDuree(totalDuJour(d) - cibleDuJour(d, i)) : '' }}
              </td>
            </tr>
          </tbody>
          <tfoot v-if="semaine">
            <tr><td colspan="2">Semaine — travail {{ formatDuree(semaine.travail) }} · absences {{ formatDuree(semaine.absences) }}</td>
              <td class="num">{{ formatDuree(semaine.travail + semaine.absences) }}</td>
              <td class="num">{{ formatDuree(semaine.cible) }}</td>
              <td class="num" :class="{ neg: semaine.solde < 0 }">{{ formatDuree(semaine.solde) }}</td></tr>
          </tfoot>
        </table>
      </div>
      <div v-else class="panel"><div class="empty">Choisis un employé.</div></div>

      <div v-if="absence" class="modal-back" @mousedown.self="absence = null">
        <div class="modal">
          <div class="modal-head"><h2>Absence — {{ emp && nomEmp(emp) }}</h2><button class="btn btn-ghost btn-icon" @click="absence = null"><Icon name="x" /></button></div>
          <div class="modal-body grid g2">
            <div class="field span2"><label class="label">Type</label>
              <select v-model="absence.type"><option v-for="[v, l] in TYPES_TEMPS.filter(([v]) => v !== 'travail')" :key="v" :value="v">{{ l }}</option></select></div>
            <div class="field"><label class="label">Du</label><input type="date" v-model="absence.du" /></div>
            <div class="field"><label class="label">Au</label><input type="date" v-model="absence.au" /></div>
            <label class="check span2"><input type="checkbox" v-model="absence.demi" /> Demi-journées</label>
            <p class="hint span2">Seuls les jours du lundi au vendredi sont saisis. Chaque jour compte comme l'objectif quotidien ({{ emp && formatDuree(cibleJour(emp)) }}).</p>
          </div>
          <div class="modal-foot"><button class="btn" @click="absence = null">Annuler</button><button class="btn btn-primary" @click="enregistrerAbsence">Enregistrer</button></div>
        </div>
      </div>
    </template>

    <!-- ═══ Soldes ═══ -->
    <template v-if="onglet === 'soldes'">
      <div class="toolbar">
        <select v-model="annee" style="width:110px">
          <option v-for="a in [+today().slice(0, 4) + 1, +today().slice(0, 4), +today().slice(0, 4) - 1, +today().slice(0, 4) - 2].map(String)" :key="a" :value="a">{{ a }}</option>
        </select>
        <span class="muted">Soldes {{ annee === today().slice(0, 4) ? 'à ce jour' : 'au 31.12.' + annee }} · semaine de référence {{ state.parametres.salaires.heuresSemaine }} h à 100 %</span>
      </div>
      <div class="panel">
        <table class="table" v-if="soldes.length">
          <thead><tr><th>Employé</th><th class="num">Travaillé</th><th class="num">Absences</th><th class="num">Heures dues</th><th class="num">Solde heures</th><th class="num">Vacances prises</th><th class="num">Droit annuel</th><th class="num">Solde vacances</th></tr></thead>
          <tbody>
            <tr v-for="{ e, s, droit } in soldes" :key="e.id">
              <td class="strong">{{ nomEmp(e) }} <span class="muted small">{{ e.tauxActivite }} %</span></td>
              <td class="num">{{ formatDuree(s.travail) }}</td>
              <td class="num">{{ formatDuree(s.absences) }}</td>
              <td class="num muted">{{ formatDuree(s.cible) }}</td>
              <td class="num strong" :class="{ neg: s.solde < 0 }">{{ formatDuree(s.solde) }}</td>
              <td class="num">{{ s.joursVacances }} j</td>
              <td class="num muted">{{ droit }} j</td>
              <td class="num strong" :class="{ neg: droit - s.joursVacances < 0 }">{{ droit - s.joursVacances }} j</td>
            </tr>
          </tbody>
        </table>
        <div v-else class="empty">Aucun employé actif.</div>
      </div>
      <p class="hint" style="margin-top:10px">Heures dues : objectif quotidien × jours ouvrables (lundi–vendredi) depuis l'entrée, sans les jours fériés — saisis-les comme « Jour férié » pour qu'ils comptent.</p>
    </template>

    <template v-if="onglet === 'employes'"><Employes /></template>
  </div>
</template>

<style scoped>
.cartes { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 14px; }
.carte { background: var(--card); border: 1px solid var(--line); border-radius: var(--radius-lg); box-shadow: var(--shadow); padding: 16px; display: flex; flex-direction: column; gap: 14px; }
.carte.present { border-color: var(--navy-600); box-shadow: 0 0 0 3px var(--navy-100); }
.carte-tete { display: flex; gap: 12px; align-items: center; }
.avatar { width: 40px; height: 40px; border-radius: 50%; background: var(--navy-100); color: var(--navy-800); display: flex; align-items: center; justify-content: center; font-weight: 700; text-transform: uppercase; flex-shrink: 0; }
.present .avatar { background: var(--navy-800); color: #fff; }
.carte-temps { display: flex; justify-content: space-between; }
.bouton-pointer { height: 44px; justify-content: center; font-size: 14px; font-weight: 600; border-radius: 10px; }
.journal-jour { display: flex; flex-wrap: wrap; gap: 4px 10px; min-height: 16px; }
.pointage { display: flex; gap: 6px; align-items: center; margin-bottom: 4px; }
.pointage input, .pointage select { height: 28px; border-color: var(--line) !important; }
tr.weekend td { background: var(--bg-2); }
tr.aujourdhui td:first-child { box-shadow: inset 3px 0 0 var(--navy-700); }
input[type="time"] { height: 28px; padding: 0 6px; border: 1px solid var(--line); border-radius: var(--radius); font: inherit; }
</style>
