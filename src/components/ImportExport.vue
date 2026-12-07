<script setup>
import { ref, computed } from 'vue'
import { open, save } from '@tauri-apps/plugin-dialog'
import { writeTextFile, writeFile } from '@tauri-apps/plugin-fs'
import { state, toast, confirmer } from '../store.js'
import { TYPES, EXPORTS, lireTableau, detecterMapping, importer, annulerImport, versCSV, versExcel } from '../lib/transfert.js'
import { today, dateCH } from '../lib/format.js'
import { ouvrirFichier } from '../lib/export.js'
import { recupererBexio, resumerBexio, importerBexio } from '../lib/bexio.js'
import { journal } from '../lib/compta.js'
import Modal from './Modal.vue'
import Icon from './Icon.vue'

const ETAPES = ['comptes', 'contacts', 'articles', 'journal', 'factures', 'achats']

// ── Import direct Bexio (API) ───────────────────────
const bx = ref({
  token: '', depuis: '',
  choix: { comptes: true, contacts: true, articles: true, devis: true, factures: true, achats: true, journal: true },
  enCours: false, progression: '', erreur: '', donnees: null,
})
const LIBELLES_BX = [['comptes', 'Plan comptable'], ['contacts', 'Contacts'], ['articles', 'Articles'], ['devis', 'Devis (avec positions)'], ['factures', 'Factures (avec positions et paiements)'], ['achats', 'Factures fournisseurs'], ['journal', 'Journal comptable (bilan et résultat)']]
const resumeBx = computed(() => (bx.value.donnees ? resumerBexio(bx.value.donnees, bx.value.choix) : []))
const comptaExistante = computed(() => journal.value.filter((e) => e.source.type !== 'document' || !state.documents.find((d) => d.id === e.source.id)?.reprise).length)

const analyserBexio = async () => {
  const b = bx.value
  if (!b.token.trim()) return toast("Colle d'abord le jeton d'accès Bexio.", 'erreur')
  b.enCours = true; b.erreur = ''; b.donnees = null
  try {
    b.donnees = await recupererBexio(b.token, { ...b.choix, journalDepuis: b.depuis }, (m) => { b.progression = m })
  } catch (e) { b.erreur = e.message || String(e) }
  b.enCours = false; b.progression = ''
}

const importerDepuisBexio = async () => {
  const b = bx.value
  const details = resumeBx.value.map(([l, n]) => `${l} : ${n}`)
  if (comptaExistante.value && b.choix.journal) details.push(`Attention : Fish contient déjà ${comptaExistante.value} écriture(s). Si elles couvrent la même période que le journal Bexio, les montants seront comptés deux fois.`)
  const ok = await confirmer({
    titre: 'Importer depuis Bexio ?',
    message: "Ces données vont être ajoutées dans Fish (les éléments déjà importés sont ignorés). Tout l'import pourra être annulé en une fois depuis l'historique.",
    details, bouton: 'Importer', motCle: comptaExistante.value && b.choix.journal ? 'IMPORTER' : undefined,
  })
  if (!ok) return
  const stats = importerBexio(b.donnees, b.choix)
  b.donnees = null
  resultat.value = { type: 'bexio', importees: Object.values(stats).reduce((x, y) => x + y, 0), ignorees: 0, messages: Object.entries(stats).map(([k, n]) => `${k} : ${n}`) }
}
const auj = today()

// ── Import ──────────────────────────────────────────
const inputFichier = ref(null)
const typeEnCours = ref('')
const imp = ref(null)
const resultat = ref(null)

const choisirFichier = (type) => { typeEnCours.value = type; inputFichier.value.click() }
const lire = async (e) => {
  const f = e.target.files[0]
  e.target.value = ''
  if (!f) return
  try {
    const { colonnes, lignes } = await lireTableau(f)
    if (!colonnes.length) throw new Error('Fichier vide.')
    const type = typeEnCours.value
    const options = Object.fromEntries((TYPES[type].options || []).map(([k, , choix]) => [k, choix[0][0]]))
    imp.value = { type, fichier: f.name, colonnes, lignes, mapping: detecterMapping(type, colonnes), options }
  } catch (err) {
    toast('Lecture impossible : ' + (err.message || err), 'erreur')
  }
}
const requisManquants = computed(() => imp.value
  ? TYPES[imp.value.type].champs.filter(([k, l]) => l.endsWith('*') && imp.value.mapping[k] === '').map(([, l]) => l.replace(' *', ''))
  : [])
const lancerImport = () => {
  const { type, lignes, mapping, options, fichier } = imp.value
  resultat.value = { type, ...importer(type, lignes, mapping, options, fichier) }
  imp.value = null
}
const annuler = async (i) => {
  if (!(await confirmer({
    titre: 'Annuler cet import ?',
    message: `« ${i.fichier} » — ${i.importees} élément(s). Tout ce que cet import a créé sera supprimé, sauf ce qui est déjà utilisé ailleurs.`,
    bouton: 'Annuler l\'import', danger: true, motCle: i.importees > 20 ? 'SUPPRIMER' : undefined,
  }))) return
  annulerImport(i.id)
  toast('Import annulé.')
}
const nbParType = computed(() => Object.fromEntries(ETAPES.map((t) => [t, (state.importsDonnees || []).filter((i) => i.type === t).reduce((s, i) => s + i.importees, 0)])))

// ── Export ──────────────────────────────────────────
const choixExport = ref(Object.fromEntries(Object.keys(EXPORTS).map((k) => [k, true])))
const selection = computed(() => Object.keys(EXPORTS).filter((k) => choixExport.value[k]))

const exporterExcel = async () => {
  const chemin = await save({ defaultPath: `Fish_export_${auj}.xlsx`, filters: [{ name: 'Excel', extensions: ['xlsx'] }] })
  if (!chemin) return
  await writeFile(chemin, await versExcel(selection.value))
  toast('Classeur Excel exporté.')
  ouvrirFichier(chemin)
}
const exporterCSV = async () => {
  const dossier = await open({ directory: true, title: 'Dossier de destination des fichiers CSV' })
  if (!dossier) return
  for (const k of selection.value) {
    const [nom, f] = EXPORTS[k]
    await writeTextFile(`${dossier}/Fish_${nom.replace(/\s+/g, '_')}_${auj}.csv`, versCSV(f()))
  }
  toast(`${selection.value.length} fichier(s) CSV exporté(s).`)
  ouvrirFichier(dossier)
}
</script>

<template>
  <div>
    <div class="panel">
      <div class="panel-head"><h2>Tout importer depuis Bexio (recommandé)</h2></div>
      <div class="panel-body">
        <p class="hint" style="margin-bottom:12px">
          Récupère directement plan comptable, contacts, articles, devis et factures avec leurs positions, factures fournisseurs et journal comptable.
          Le bilan et le compte de résultat sont recalculés à partir du journal : avec le journal complet, ils sont identiques à Bexio.
        </p>
        <div class="grid g2">
          <div class="field">
            <label class="label">Jeton d'accès personnel Bexio</label>
            <input type="password" v-model.trim="bx.token" placeholder="Colle ici le jeton (il n'est pas enregistré)" autocomplete="off" />
            <span class="hint">À créer sur developer.bexio.com, connecté avec ton compte Bexio : « Personal Access Token ».</span>
          </div>
          <div class="field">
            <label class="label">Journal à partir du (vide = tout l'historique)</label>
            <input type="date" v-model="bx.depuis" />
            <span class="hint">Tout l'historique est le plus sûr : les soldes d'ouverture viennent avec.</span>
          </div>
        </div>
        <div class="choix" style="margin-top:12px">
          <label v-for="[k, l] in LIBELLES_BX" :key="k" class="check"><input type="checkbox" v-model="bx.choix[k]" :disabled="bx.enCours" /> {{ l }}</label>
        </div>
        <div class="actions" style="margin-top:14px">
          <button class="btn btn-primary" :disabled="bx.enCours" @click="analyserBexio"><Icon name="refresh" :size="14" /> {{ bx.enCours ? 'Récupération…' : '1. Analyser (lecture seule)' }}</button>
          <button v-if="bx.donnees" class="btn btn-primary" @click="importerDepuisBexio"><Icon name="download" :size="14" /> 2. Importer dans Fish</button>
          <span v-if="bx.progression" class="small muted">{{ bx.progression }}</span>
        </div>
        <div v-if="bx.erreur" class="notice notice-err" style="margin-top:12px">{{ bx.erreur }}</div>
        <div v-if="bx.donnees" class="notice" style="margin-top:12px">
          <strong>Trouvé dans Bexio :</strong> {{ resumeBx.map(([l, n]) => l + ' ' + n).join(' · ') }}
          <ul v-if="bx.donnees.avertissements.length" class="small" style="margin:8px 0 0; padding-left:18px">
            <li v-for="a in bx.donnees.avertissements" :key="a">{{ a }}</li>
          </ul>
        </div>
      </div>
    </div>

    <div class="panel">
      <div class="panel-head"><h2>Ou importer des fichiers CSV / Excel (Bexio ou autre logiciel)</h2></div>
      <div class="panel-body">
        <p class="hint" style="margin-bottom:12px">
          Dans Bexio, exporte chaque liste en CSV ou Excel, puis importe-la ici dans cet ordre. Les colonnes sont reconnues automatiquement (français, allemand, anglais) et tu vérifies la correspondance avant d'importer.
          Pour la comptabilité, choisis <strong>soit</strong> le journal de l'exercice, <strong>soit</strong> les soldes d'ouverture au 1er janvier (Paramètres › Plan comptable) — pas les deux.
        </p>
        <div class="etapes">
          <div v-for="(t, i) in ETAPES" :key="t" class="etape">
            <div class="etape-num">{{ i + 1 }}</div>
            <div class="etape-texte">
              <div class="strong">{{ TYPES[t].titre }} <span v-if="nbParType[t]" class="tag tag-paye" style="margin-left:6px">{{ nbParType[t] }} importé(s)</span></div>
              <div class="small muted">{{ TYPES[t].aide }}</div>
            </div>
            <button class="btn" @click="choisirFichier(t)"><Icon name="upload" :size="14" /> Importer</button>
          </div>
        </div>
        <input ref="inputFichier" type="file" accept=".csv,.txt,.xlsx,.xls,.ods" style="display:none" @change="lire" />
      </div>
    </div>

    <div class="panel" v-if="state.importsDonnees?.length">
      <div class="panel-head"><h2>Historique des imports</h2></div>
      <table class="table">
        <thead><tr><th>Date</th><th>Type</th><th>Fichier</th><th class="num">Importés</th><th class="num">Ignorés</th><th></th></tr></thead>
        <tbody>
          <tr v-for="i in state.importsDonnees" :key="i.id">
            <td class="w1">{{ dateCH(i.date.slice(0, 10)) }} <span class="muted small">{{ i.date.slice(11, 16) }}</span></td>
            <td>{{ i.type === 'bexio' ? 'Bexio (API)' : TYPES[i.type]?.titre }}<div v-if="i.detail" class="small muted">{{ Object.entries(i.detail).map(([k, n]) => k + ' ' + n).join(' · ') }}</div></td>
            <td class="ellipsis muted" style="max-width:280px">{{ i.fichier }}</td>
            <td class="num">{{ i.importees }}</td>
            <td class="num muted">{{ i.ignorees }}</td>
            <td class="w1"><button class="btn btn-sm btn-ghost btn-danger" @click="annuler(i)">Annuler l'import</button></td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="panel">
      <div class="panel-head"><h2>Exporter les données</h2></div>
      <div class="panel-body">
        <div class="choix">
          <label v-for="(e, k) in EXPORTS" :key="k" class="check"><input type="checkbox" v-model="choixExport[k]" /> {{ e[0] }}</label>
        </div>
        <div class="actions" style="margin-top:14px">
          <button class="btn btn-primary" :disabled="!selection.length" @click="exporterExcel"><Icon name="download" :size="14" /> Excel (un classeur, une feuille par liste)</button>
          <button class="btn" :disabled="!selection.length" @click="exporterCSV"><Icon name="folder" :size="14" /> CSV (un fichier par liste)</button>
        </div>
        <p class="hint" style="margin-top:10px">Format lisible par Excel, ta fiduciaire ou un autre logiciel (séparateur « ; », UTF-8). Pour une copie complète restaurable, utilise plutôt la sauvegarde JSON ci-dessous.</p>
      </div>
    </div>

    <!-- Correspondance des colonnes -->
    <Modal v-if="imp" :titre="`Importer : ${TYPES[imp.type].titre}`" taille="lg" @fermer="imp = null">
      <p class="small muted" style="margin-bottom:12px">{{ imp.fichier }} — {{ imp.lignes.length }} ligne(s). Vérifie à quelle colonne correspond chaque champ.</p>
      <div class="grid g3">
        <div class="field" v-for="[k, l] in TYPES[imp.type].champs" :key="k">
          <label class="label">{{ l }}</label>
          <select v-model="imp.mapping[k]">
            <option value="">— aucune —</option>
            <option v-for="(c, i) in imp.colonnes" :key="i" :value="i">{{ c || `Colonne ${i + 1}` }}</option>
          </select>
        </div>
        <div class="field" v-for="[k, l, choix] in TYPES[imp.type].options || []" :key="k">
          <label class="label">{{ l }}</label>
          <select v-model="imp.options[k]"><option v-for="[v, t] in choix" :key="v" :value="v">{{ t }}</option></select>
        </div>
      </div>
      <div class="section-title">Aperçu</div>
      <div style="overflow-x:auto">
        <table class="table table-compact small">
          <thead><tr><th v-for="[k, l] in TYPES[imp.type].champs.filter(([k]) => imp.mapping[k] !== '')" :key="k">{{ l.replace(' *', '') }}</th></tr></thead>
          <tbody>
            <tr v-for="(r, j) in imp.lignes.slice(0, 5)" :key="j">
              <td v-for="[k] in TYPES[imp.type].champs.filter(([k]) => imp.mapping[k] !== '')" :key="k" class="ellipsis" style="max-width:200px">{{ r[imp.mapping[k]] }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <template #pied>
        <span v-if="requisManquants.length" class="small neg" style="margin-right:auto">Champs requis manquants : {{ requisManquants.join(', ') }}</span>
        <button class="btn" @click="imp = null">Annuler</button>
        <button class="btn btn-primary" :disabled="requisManquants.length > 0" @click="lancerImport">Importer {{ imp.lignes.length }} ligne(s)</button>
      </template>
    </Modal>

    <Modal v-if="resultat" titre="Import terminé" @fermer="resultat = null">
      <p><strong>{{ resultat.importees }}</strong> élément(s) importé(s){{ resultat.ignorees ? `, ${resultat.ignorees} ligne(s) ignorée(s) (incomplètes ou déjà présentes)` : '' }}.</p>
      <ul v-if="resultat.messages.length" class="small muted" style="margin:10px 0 0; padding-left:18px">
        <li v-for="m in resultat.messages" :key="m">{{ m }}</li>
      </ul>
      <p v-if="resultat.type === 'factures' || resultat.type === 'achats'" class="hint" style="margin-top:10px">Ces factures sont marquées « reprise » : elles ne créent pas d'écriture (déjà comptabilisées dans Bexio), mais leurs paiements futurs se rapprochent normalement depuis la banque.</p>
      <template #pied><button class="btn btn-primary" @click="resultat = null">OK</button></template>
    </Modal>
  </div>
</template>

<style scoped>
.etapes { display: flex; flex-direction: column; gap: 8px; }
.etape { display: flex; align-items: center; gap: 14px; padding: 10px 12px; border: 1px solid var(--line-2); border-radius: var(--radius); }
.etape-num { width: 26px; height: 26px; border-radius: 50%; background: var(--navy-800); color: #fff; display: flex; align-items: center; justify-content: center; font-weight: 600; font-size: 12px; flex-shrink: 0; }
.etape-texte { flex: 1; min-width: 0; }
.choix { display: flex; flex-wrap: wrap; gap: 10px 22px; }
</style>
