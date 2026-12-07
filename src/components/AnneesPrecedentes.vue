<script setup>
import { ref, computed, reactive } from 'vue'
import { state, toast, confirmer } from '../store.js'
import { SECTIONS, comparaison, lireComptesAnnuels, garderFichier, nouvelExercice, totauxExercice, enregistrerExercice, exerciceExistant } from '../lib/exercices.js'
import { modeConfidentiel } from '../lib/ia.js'
import { chf, dateCH, uid } from '../lib/format.js'
import Modal from './Modal.vue'
import Icon from './Icon.vue'

const tableau = computed(() => comparaison())
const aDesAnnees = computed(() => state.exercicesAnterieurs.length > 0)

// ── Import ──────────────────────────────────────────
const entree = ref(null)
const lecture = ref('')
const file = ref([]) // exercices lus, vérifiés un par un
const edite = ref(null)
const remarques = ref('')
const totaux = computed(() => (edite.value ? totauxExercice(edite.value) : null))
const remplace = computed(() => (edite.value ? exerciceExistant(edite.value) : null))
const suivant = () => { const x = file.value.shift(); edite.value = x ? reactive(x.e) : null; remarques.value = x?.remarques || '' }

const importer = async (ev) => {
  const fichiers = [...ev.target.files]
  ev.target.value = ''
  for (const f of fichiers) {
    lecture.value = f.name
    try {
      const octets = new Uint8Array(await f.arrayBuffer())
      const r = await lireComptesAnnuels(f.name, octets)
      const pieceId = await garderFichier(f.name, octets)
      for (const e of r.exercices) file.value.push({ e: { ...e, pieceId }, remarques: r.remarques })
    } catch (e) { toast(`${f.name} : ${e.message}`, 'erreur') }
  }
  lecture.value = ''
  if (!edite.value) suivant()
}

const ajouterLigne = (section) => edite.value.lignes.push({ id: uid(), section, numero: '', nom: '', montant: null })
const retirer = (l) => { edite.value.lignes = edite.value.lignes.filter((x) => x !== l) }
const saisir = () => { const e = nouvelExercice(); edite.value = reactive(e); remarques.value = ''; for (const s of Object.keys(SECTIONS)) ajouterLigne(s) }
const modifier = (id) => { const e = state.exercicesAnterieurs.find((x) => x.id === id); if (e) { edite.value = reactive(JSON.parse(JSON.stringify(e))); remarques.value = '' } }
const enregistrer = async () => {
  const e = edite.value
  if (!e.debut || !e.fin || e.debut >= e.fin) return toast('Vérifie les dates de l\'exercice.', 'erreur')
  if (e.fin >= state.parametres.exercice.debut) return toast(`Cet exercice doit se terminer avant le ${dateCH(state.parametres.exercice.debut)} (début de l'exercice en cours).`, 'erreur')
  if (!e.lignes.some((l) => l.nom.trim() && +l.montant)) return toast('Ajoute au moins un compte avec un montant.', 'erreur')
  if (totaux.value.problemes.length && !(await confirmer({ titre: 'Enregistrer malgré l\'écart ?', message: 'Les chiffres ne concordent pas. L\'IA s\'appuiera dessus :', details: totaux.value.problemes, bouton: 'Enregistrer quand même' }))) return
  enregistrerExercice(e)
  toast(`Exercice ${e.fin.slice(0, 4)} enregistré.`)
  suivant()
}
const supprimer = async (e) => {
  if (!(await confirmer({ titre: `Supprimer l'exercice ${e.annee} ?`, message: 'Les chiffres importés sont retirés. Tes écritures ne changent pas.', bouton: 'Supprimer', danger: true }))) return
  state.exercicesAnterieurs = state.exercicesAnterieurs.filter((x) => x.id !== e.id)
}
const evolution = (l) => {
  const [a, b] = tableau.value.exercices.slice(1)
  const x = a && l.montants[a.id], y = b && l.montants[b.id]
  return x && y ? `${x >= y ? '+' : ''}${Math.round((x - y) / Math.abs(y) * 100)} % entre ${b.annee} et ${a.annee}` : ''
}
</script>

<template>
  <div>
    <div class="panel no-print">
      <div class="panel-head"><h2>Bilans et résultats des années précédentes</h2>
        <div class="actions">
          <button class="btn" @click="saisir"><Icon name="plus" :size="14" /> Saisir à la main</button>
          <button class="btn btn-primary" :disabled="!!lecture" @click="entree.click()"><Icon name="upload" :size="14" /> {{ lecture ? 'Lecture…' : 'Importer' }}</button>
          <input ref="entree" type="file" multiple hidden accept=".pdf,.jpg,.jpeg,.png,.webp,.xlsx,.xls,.ods,.csv" @change="importer" />
        </div>
      </div>
      <div class="panel-body">
        <p v-if="lecture">Lecture de « {{ lecture }} »… <span v-if="modeConfidentiel()" class="muted">Sur ce PC, cela peut prendre quelques minutes.</span></p>
        <p class="hint">PDF, photo, Excel ou CSV. Tu vérifies les chiffres avant de les enregistrer. Ils servent à comparer et à informer l'IA : aucune écriture comptable n'est créée.
          <template v-if="modeConfidentiel()">Les PDF et photos sont lus par l'IA locale, rien ne quitte ce PC.</template>
          <template v-else>Les PDF et photos sont envoyés à Claude pour être lus.</template></p>
        <label class="label" style="margin-top:12px">Ce que l'IA doit retenir sur l'entreprise</label>
        <textarea v-model="state.ia.memoire" rows="3" maxlength="3000" placeholder="Ex. : le loyer a augmenté en juillet 2024. Le véhicule est en leasing jusqu'en 2027. Le gros client de 2023 ne revient pas."></textarea>
      </div>
    </div>

    <div v-if="aDesAnnees" class="panel">
      <div style="overflow-x:auto">
        <table class="table">
          <thead><tr><th>Compte</th><th></th>
            <th v-for="e in tableau.exercices" :key="e.id" class="num">
              {{ e.annee }}<div v-if="e.enCours" class="small muted">au {{ dateCH(e.au) }}</div>
              <div v-else class="no-print">
                <button class="btn btn-ghost btn-sm" @click="modifier(e.id)">Modifier</button>
                <button class="btn btn-ghost btn-icon" title="Supprimer" @click="supprimer(e)"><Icon name="trash" :size="12" /></button>
              </div>
            </th></tr></thead>
          <tbody v-for="s in tableau.sections" :key="s.section">
            <tr class="titre"><td colspan="2" class="strong">{{ s.titre }}</td><td v-for="e in tableau.exercices" :key="e.id" class="num strong">{{ chf(e.totaux[s.section + 's']) }}</td></tr>
            <tr v-for="l in s.lignes" :key="l.numero + l.nom" :title="evolution(l)">
              <td class="mono w1">{{ l.numero }}</td><td>{{ l.nom }}</td>
              <td v-for="e in tableau.exercices" :key="e.id" class="num">{{ l.montants[e.id] ? chf(l.montants[e.id]) : '' }}</td>
            </tr>
          </tbody>
          <tfoot><tr><td colspan="2">Bénéfice / perte</td><td v-for="e in tableau.exercices" :key="e.id" class="num" :class="{ neg: e.totaux.resultat < 0 }">{{ e.totaux.aResultat ? chf(e.totaux.resultat) : '—' }}</td></tr></tfoot>
        </table>
      </div>
      <div v-for="e in tableau.exercices.filter((x) => !x.enCours && x.totaux.problemes.length)" :key="e.id" class="notice notice-err" style="margin:12px">{{ e.annee }} : {{ e.totaux.problemes.join(' ') }}</div>
    </div>
    <div v-else class="panel"><div class="empty">Aucune année enregistrée. Importe par exemple le bilan et le compte de résultat de ta fiduciaire.</div></div>

    <Modal v-if="edite" :titre="`Vérifier l'exercice ${edite.fin.slice(0, 4)}`" taille="lg" @fermer="suivant">
      <div class="dates">
        <label>Du<input type="date" v-model="edite.debut" /></label>
        <label>Au<input type="date" v-model="edite.fin" /></label>
        <span v-if="edite.source" class="small muted">{{ edite.source }}</span>
      </div>
      <div v-if="remarques" class="notice" style="margin-top:10px">À vérifier : {{ remarques }}</div>
      <div v-if="remplace" class="notice" style="margin-top:10px">Cette année existe déjà : les parties présentes ici (bilan ou résultat) remplaceront les anciennes.</div>
      <div v-for="p in totaux.problemes" :key="p" class="notice notice-err" style="margin-top:10px">{{ p }}</div>
      <div v-if="!totaux.problemes.length && totaux.aBilan && totaux.actifs" class="notice" style="margin-top:10px">Le bilan est équilibré<template v-if="totaux.aResultat">, résultat {{ chf(totaux.resultat) }}</template>.</div>
      <template v-for="(titre, s) in SECTIONS" :key="s">
        <div class="section"><span class="strong">{{ titre }}</span><span class="num strong">{{ chf(totaux[s + 's']) }}</span></div>
        <div v-for="l in edite.lignes.filter((x) => x.section === s)" :key="l.id" class="ligne">
          <input type="text" v-model.trim="l.numero" class="mono" placeholder="N°" />
          <input type="text" v-model="l.nom" placeholder="Libellé" />
          <input type="number" step="0.01" v-model.number="l.montant" />
          <select v-model="l.section"><option v-for="(t, k) in SECTIONS" :key="k" :value="k">{{ t }}</option></select>
          <button class="btn btn-ghost btn-icon" title="Retirer" @click="retirer(l)"><Icon name="x" :size="13" /></button>
        </div>
        <button class="btn btn-ghost btn-sm" @click="ajouterLigne(s)"><Icon name="plus" :size="12" /> Ligne</button>
      </template>
      <label class="label" style="margin-top:14px">Note sur cette année (l'IA la lira)</label>
      <textarea v-model="edite.note" rows="2" maxlength="1000"></textarea>
      <template #pied>
        <button class="btn" @click="suivant">{{ file.length ? 'Passer' : 'Annuler' }}</button>
        <button class="btn btn-primary" @click="enregistrer">Enregistrer</button>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.titre td { background: var(--bg-2); }
.dates { display: flex; gap: 12px; align-items: end; }
.dates input { width: 150px; display: block; }
.section { display: flex; justify-content: space-between; margin: 16px 0 6px; padding-bottom: 4px; border-bottom: 1px solid var(--line); }
.ligne { display: grid; grid-template-columns: 80px minmax(0, 1fr) 130px 110px 28px; gap: 6px; margin-bottom: 4px; }
.ligne input[type='number'] { text-align: right; }
</style>
