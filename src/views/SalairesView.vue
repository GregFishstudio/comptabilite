<script setup>
import { ref, computed } from 'vue'
import { save } from '@tauri-apps/plugin-dialog'
import { writeFile } from '@tauri-apps/plugin-fs'
import { state, ui, toast, confirmer, comptesIdx } from '../store.js'
import {
  calculsFiches, creerFiche, gainsProposes, tauxActuels, libellePeriode, bornesPeriode, syntheseTemps, formatDuree,
} from '../lib/personnel.js'
import { genererFicheSalaire } from '../lib/pdfSalaire.js'
import { chf, dateCH, today, uid, r2, telechargerCSV, nettoyerNomFichier } from '../lib/format.js'
import { ouvrirFichier } from '../lib/export.js'
import Employes from '../components/Employes.vue'
import CompteSelect from '../components/CompteSelect.vue'
import Modal from '../components/Modal.vue'
import Icon from '../components/Icon.vue'

const S = state.parametres.salaires
const onglet = ref(ui.params.onglet || (state.employes.length ? 'fiches' : 'employes'))
const ONGLETS = [['fiches', 'Fiches de salaire'], ['annuel', 'Récapitulatif annuel'], ['employes', 'Employés'], ['parametres', 'Taux & comptes']]
const nomEmp = (e) => (e ? `${e.prenom} ${e.nom}`.trim() : '—')
const employe = (id) => state.employes.find((e) => e.id === id)

// ── Fiches du mois ──────────────────────────────────
const ficheParam = state.fichesSalaire.find((f) => f.id === ui.params.fiche)
const periode = ref(ficheParam?.periode || today().slice(0, 7))
const selId = ref(ficheParam?.id || null)
const sel = computed(() => state.fichesSalaire.find((f) => f.id === selId.value))
const calc = computed(() => sel.value && calculsFiches.value.get(sel.value.id))
const verrouille = computed(() => sel.value?.statut === 'valide')

const decaler = (n) => {
  const [y, m] = periode.value.split('-').map(Number)
  const d = new Date(y, m - 1 + n, 1)
  periode.value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
  selId.value = null
}
const fichesMois = computed(() => state.fichesSalaire.filter((f) => f.periode === periode.value)
  .map((f) => ({ f, e: employe(f.employeId), c: calculsFiches.value.get(f.id) }))
  .sort((a, b) => nomEmp(a.e).localeCompare(nomEmp(b.e))))
const totauxMois = computed(() => fichesMois.value.reduce((t, { c }) => ({ brut: t.brut + c.brut, net: t.net + c.net, employeur: t.employeur + c.totalEmployeur, cout: t.cout + c.coutTotal }), { brut: 0, net: 0, employeur: 0, cout: 0 }))
const aPreparer = computed(() => {
  const { du, au } = bornesPeriode(periode.value)
  return state.employes.filter((e) => e.actif !== false && (!e.entree || e.entree <= au) && (!e.sortie || e.sortie >= du) && !state.fichesSalaire.some((f) => f.employeId === e.id && f.periode === periode.value))
})
const preparer = () => {
  const n = aPreparer.value.map((e) => creerFiche(e, periode.value)).length
  toast(`${n} fiche(s) préparée(s) pour ${libellePeriode(periode.value)}.`)
}

const tempsFiche = computed(() => {
  const e = sel.value && employe(sel.value.employeId)
  if (!e) return null
  const { du, au } = bornesPeriode(sel.value.periode)
  return syntheseTemps(e, du, au)
})

const actualiser = async () => {
  if (!(await confirmer({ titre: 'Recalculer la fiche ?', message: 'Les lignes de salaire et les taux sont repris du contrat et de la pointeuse. Les lignes ajoutées à la main sont conservées.', bouton: 'Recalculer' }))) return
  const e = employe(sel.value.employeId)
  const manuels = sel.value.gains.filter((g) => g.manuel)
  sel.value.gains = [...gainsProposes(e, sel.value.periode), ...manuels]
  sel.value.taux = tauxActuels(e)
}
const ajouterGain = (soumis = true) => sel.value.gains.push({ id: uid(), libelle: soumis ? 'Prime' : 'Indemnité non soumise', montant: 0, soumis, manuel: true })
const ajouterFrais = () => { sel.value.frais = sel.value.frais || []; sel.value.frais.push({ id: uid(), libelle: 'Frais de déplacement', montant: 0 }) }
const heuresSup = () => {
  const e = employe(sel.value.employeId)
  const h = r2(Math.max(0, tempsFiche.value.solde) / 60)
  const tauxH = e.typeSalaire === 'horaire' ? Number(e.tauxHoraire) : r2((Number(e.salaireMensuel) || 0) / (S.heuresSemaine * (e.tauxActivite || 100) / 100 * 52 / 12))
  sel.value.gains.push({ id: uid(), libelle: `Heures supplémentaires (${h} h × ${chf(tauxH)} × 125 %)`, montant: r2(h * tauxH * 1.25), soumis: true, manuel: true })
}

const assurerComptes = () => {
  const noms = { [S.comptes.impotSource]: 'Impôt à la source', [S.comptes.aPayer]: 'Salaires nets à payer' }
  for (const [n, nom] of Object.entries(noms)) if (n && !comptesIdx.value.has(n)) state.comptes.push({ numero: n, nom, type: 'passif', actif: true })
}
const valider = async (fiches) => {
  const liste = fiches.filter((f) => f.statut !== 'valide')
  if (!liste.length) return
  const ok = await confirmer({
    titre: liste.length > 1 ? `Valider ${liste.length} fiches ?` : `Valider la fiche de ${nomEmp(employe(liste[0].employeId))} ?`,
    message: 'Le salaire et les charges sociales sont comptabilisés à la date de paiement. Une fiche validée n\'est plus modifiable (tu peux la dévalider).',
    details: liste.map((f) => `${nomEmp(employe(f.employeId))} — net ${chf(calculsFiches.value.get(f.id).net)}`),
    bouton: 'Valider et comptabiliser',
  })
  if (!ok) return
  assurerComptes()
  liste.forEach((f) => { f.statut = 'valide'; f.valideLe = new Date().toISOString() })
  toast(`${liste.length} fiche(s) validée(s).`)
}
const devalider = async () => {
  if (!(await confirmer({ titre: 'Dévalider la fiche ?', message: 'Ses écritures comptables (et le versement éventuel) sont retirées. Si le salaire a été versé ou annoncé aux assurances, pense à corriger aussi de leur côté.', bouton: 'Dévalider', danger: true }))) return
  sel.value.statut = 'brouillon'
  delete sel.value.paiement
}
const supprimer = async () => {
  const f = sel.value
  if (!(await confirmer({ titre: 'Supprimer cette fiche ?', message: `${nomEmp(employe(f.employeId))} — ${libellePeriode(f.periode)}`, bouton: 'Supprimer', danger: true, motCle: f.statut === 'valide' ? 'SUPPRIMER' : undefined }))) return
  state.fichesSalaire = state.fichesSalaire.filter((x) => x.id !== f.id)
  selId.value = null
}

// Versement
const versement = ref(null)
const ouvrirVersement = () => { versement.value = { date: sel.value.datePaiement || today(), compte: state.comptesBancaires[0]?.compte || '1020' } }
const retirerVersement = () => { delete sel.value.paiement }
const enregistrerVersement = () => { sel.value.paiement = { ...versement.value }; versement.value = null; toast('Versement enregistré.') }

// PDF
const pdfFiche = async (f) => {
  const e = employe(f.employeId)
  const { du, au } = bornesPeriode(f.periode)
  const temps = syntheseTemps(e, du, au)
  const pdf = genererFicheSalaire({ fiche: f, calc: calculsFiches.value.get(f.id), employe: e, entreprise: state.entreprise, temps: temps.travail + temps.absences > 0 ? temps : null })
  const nom = `Salaire_${f.periode}_${nettoyerNomFichier(nomEmp(e))}.pdf`
  const dossier = state.parametres.documents.dossierPDF
  const chemin = dossier ? `${dossier}/${nom}` : await save({ defaultPath: nom, filters: [{ name: 'PDF', extensions: ['pdf'] }] })
  if (!chemin) return
  await writeFile(chemin, new Uint8Array(pdf.output('arraybuffer')))
  ouvrirFichier(chemin)
}

// ── Récapitulatif annuel ────────────────────────────
const annee = ref(today().slice(0, 4))
const recap = computed(() => {
  const parEmp = new Map()
  for (const f of state.fichesSalaire) {
    if (!f.periode.startsWith(annee.value) || f.statut !== 'valide') continue
    const c = calculsFiches.value.get(f.id)
    const x = parEmp.get(f.employeId) || { e: employe(f.employeId), mois: 0, brut: 0, baseAvs: 0, baseAc: 0, avs: 0, ac: 0, aanp: 0, ijm: 0, lpp: 0, impot: 0, frais: 0, allocations: 0, net: 0, employeur: 0 }
    const r = (mot) => c.retenues.filter((y) => y.libelle.includes(mot)).reduce((s, y) => s + y.montant, 0)
    x.mois++; x.brut += c.brut; x.baseAvs += c.baseAvs; x.baseAc += c.baseAc
    x.avs += r('AVS'); x.ac += r('chômage'); x.aanp += r('AANP'); x.ijm += r('IJM'); x.lpp += r('LPP')
    x.impot += c.impot?.montant || 0; x.frais += c.frais; x.allocations += c.allocations; x.net += c.net; x.employeur += c.totalEmployeur
    parEmp.set(f.employeId, x)
  }
  return [...parEmp.values()].sort((a, b) => nomEmp(a.e).localeCompare(nomEmp(b.e)))
})
const COLS = [['mois', 'Mois'], ['brut', 'Brut'], ['avs', 'AVS/AI/APG'], ['ac', 'AC'], ['aanp', 'AANP'], ['ijm', 'IJM'], ['lpp', 'LPP'], ['impot', 'Impôt source'], ['allocations', 'Allocations'], ['frais', 'Frais'], ['net', 'Net'], ['employeur', 'Charges employeur']]
const total = (k) => recap.value.reduce((s, x) => s + x[k], 0)
const exporterRecap = () => telechargerCSV(`salaires_${annee.value}.csv`, [
  ['Employé', 'N° AVS', 'Base AVS', 'Base AC', ...COLS.map(([, l]) => l)],
  ...recap.value.map((x) => [nomEmp(x.e), x.e?.avs || '', r2(x.baseAvs), r2(x.baseAc), ...COLS.map(([k]) => (k === 'mois' ? x[k] : r2(x[k])))]),
])
const anneesDispo = computed(() => [...new Set([today().slice(0, 4), ...state.fichesSalaire.map((f) => f.periode.slice(0, 4))])].sort().reverse())
</script>

<template>
  <div class="page page-wide">
    <div class="page-head">
      <div><h1>Salaires</h1><div class="sub">Fiches de salaire, cotisations sociales et comptabilisation</div></div>
    </div>

    <div class="tabs">
      <button v-for="[id, l] in ONGLETS" :key="id" class="tab" :class="{ active: onglet === id }" @click="onglet = id">{{ l }}</button>
    </div>

    <!-- ═══ Fiches ═══ -->
    <template v-if="onglet === 'fiches'">
      <div class="toolbar">
        <div class="seg">
          <button @click="decaler(-1)">‹</button>
          <button class="active" style="min-width:140px; text-transform:capitalize">{{ libellePeriode(periode) }}</button>
          <button @click="decaler(1)">›</button>
        </div>
        <button v-if="aPreparer.length" class="btn btn-primary" @click="preparer"><Icon name="plus" :size="14" /> Préparer {{ aPreparer.length }} fiche(s)</button>
        <button v-if="fichesMois.some(({ f }) => f.statut !== 'valide')" class="btn" @click="valider(fichesMois.map(({ f }) => f))"><Icon name="check" :size="14" /> Tout valider</button>
      </div>

      <div class="split" :style="sel ? '' : 'grid-template-columns:1fr'">
        <div>
          <div class="panel">
            <table class="table" v-if="fichesMois.length">
              <thead><tr><th>Employé</th><th class="num">Brut</th><th class="num">Déductions</th><th class="num">Net</th><th class="num">Charges employeur</th><th>Statut</th></tr></thead>
              <tbody>
                <tr v-for="{ f, e, c } in fichesMois" :key="f.id" class="click" :class="{ sel: f.id === selId }" @click="selId = f.id">
                  <td class="strong">{{ nomEmp(e) }}</td>
                  <td class="num">{{ chf(c.brut) }}</td>
                  <td class="num muted">−{{ chf(c.totalSociales + (c.impot?.montant || 0)) }}</td>
                  <td class="num strong">{{ chf(c.net) }}</td>
                  <td class="num muted">{{ chf(c.totalEmployeur) }}</td>
                  <td class="w1"><span class="tag" :class="f.paiement ? 'tag-paye' : f.statut === 'valide' ? 'tag-ouvert' : 'tag-brouillon'">{{ f.paiement ? 'Versé' : f.statut === 'valide' ? 'Validé' : 'Brouillon' }}</span></td>
                </tr>
              </tbody>
              <tfoot><tr><td>{{ fichesMois.length }} fiche(s)</td><td class="num">{{ chf(totauxMois.brut) }}</td><td></td><td class="num">{{ chf(totauxMois.net) }}</td><td class="num">{{ chf(totauxMois.employeur) }}</td><td class="small muted nowrap">coût {{ chf(totauxMois.cout) }}</td></tr></tfoot>
            </table>
            <div v-else class="empty">
              <template v-if="!state.employes.length">Aucun employé. <a href="#" @click.prevent="onglet = 'employes'">Ajouter un employé</a></template>
              <template v-else>Aucune fiche pour {{ libellePeriode(periode) }}. Clique sur « Préparer ».</template>
            </div>
          </div>
          <p class="hint" style="margin-top:10px">
            Le versement des salaires depuis la banque se rapproche sur le compte {{ S.comptes.aPayer }} (Banque › Affecter à un compte). Les cotisations payées aux assurances se rapprochent sur {{ S.comptes.assurances }}, l'impôt à la source sur {{ S.comptes.impotSource }}.
          </p>
        </div>

        <!-- Éditeur de fiche -->
        <div v-if="sel" class="panel sticky">
          <div class="panel-head">
            <h2>{{ nomEmp(employe(sel.employeId)) }} — <span style="text-transform:capitalize">{{ libellePeriode(sel.periode) }}</span></h2>
            <button class="btn btn-ghost btn-icon" @click="selId = null"><Icon name="x" :size="14" /></button>
          </div>
          <div class="panel-body">
            <div class="grid g2" style="margin-bottom:12px">
              <div class="field"><label class="label">Date de paiement</label><input type="date" v-model="sel.datePaiement" :disabled="verrouille" /></div>
              <div class="field" v-if="tempsFiche"><label class="label">Pointeuse du mois</label>
                <div class="small" style="padding-top:7px">{{ formatDuree(tempsFiche.travail) }} travaillées · solde <span :class="{ neg: tempsFiche.solde < 0 }">{{ formatDuree(tempsFiche.solde) }}</span></div></div>
            </div>

            <div class="section-title" style="margin-top:0">Salaire</div>
            <div v-for="(g, i) in sel.gains" :key="g.id" class="ligne-fiche">
              <input type="text" v-model="g.libelle" :disabled="verrouille" />
              <input type="number" v-model.number="g.montant" step="0.05" :disabled="verrouille" />
              <label class="check small" title="Soumis aux cotisations AVS"><input type="checkbox" v-model="g.soumis" :disabled="verrouille" /> AVS</label>
              <button v-if="!verrouille" class="btn btn-ghost btn-icon" @click="sel.gains.splice(i, 1)"><Icon name="x" :size="13" /></button>
            </div>
            <div v-if="!verrouille" class="actions" style="margin:4px 0 10px">
              <button class="btn btn-sm" @click="ajouterGain(true)"><Icon name="plus" :size="12" /> Prime / supplément</button>
              <button class="btn btn-sm" @click="ajouterGain(false)"><Icon name="plus" :size="12" /> Non soumis</button>
              <button v-if="tempsFiche && tempsFiche.solde > 0" class="btn btn-sm" @click="heuresSup">Heures sup. ({{ formatDuree(tempsFiche.solde) }})</button>
            </div>

            <div class="section-title">Frais remboursés (non soumis)</div>
            <div v-for="(x, i) in sel.frais || []" :key="x.id" class="ligne-fiche">
              <input type="text" v-model="x.libelle" :disabled="verrouille" />
              <input type="number" v-model.number="x.montant" step="0.05" :disabled="verrouille" />
              <span></span>
              <button v-if="!verrouille" class="btn btn-ghost btn-icon" @click="sel.frais.splice(i, 1)"><Icon name="x" :size="13" /></button>
            </div>
            <button v-if="!verrouille" class="btn btn-sm" @click="ajouterFrais"><Icon name="plus" :size="12" /> Frais</button>

            <hr class="sep" />
            <dl class="kv">
              <dt class="strong" style="color:var(--ink)">Salaire brut</dt><dd class="strong">{{ chf(calc.brut) }}</dd>
              <template v-for="r in calc.retenues" :key="r.libelle">
                <dt>{{ r.libelle }} <span v-if="r.taux" class="small">{{ r.taux }} %</span></dt><dd>−{{ chf(r.montant) }}</dd>
              </template>
              <template v-if="calc.impot"><dt>Impôt à la source <span class="small">{{ calc.impot.taux }} %</span></dt><dd>−{{ chf(calc.impot.montant) }}</dd></template>
              <template v-if="calc.allocations"><dt>Allocations familiales</dt><dd>{{ chf(calc.allocations) }}</dd></template>
              <template v-if="calc.frais"><dt>Frais</dt><dd>{{ chf(calc.frais) }}</dd></template>
              <template v-if="calc.arrondi"><dt>Arrondi</dt><dd>{{ chf(calc.arrondi) }}</dd></template>
            </dl>
            <hr class="sep" style="border-color:var(--ink)" />
            <dl class="kv">
              <dt class="strong" style="color:var(--ink)">Net à verser</dt><dd class="strong" style="font-size:17px">{{ chf(calc.net) }}</dd>
              <dt>Charges employeur</dt><dd>{{ chf(calc.totalEmployeur) }}</dd>
              <dt>Coût total</dt><dd>{{ chf(calc.coutTotal) }}</dd>
            </dl>
            <div v-if="sel.paiement" class="notice" style="margin-top:12px">Versé le {{ dateCH(sel.paiement.date) }} depuis le compte {{ sel.paiement.compte }}. <a href="#" @click.prevent="retirerVersement">Retirer</a></div>
            <div class="field" style="margin-top:12px"><label class="label">Remarque (imprimée)</label><textarea v-model="sel.remarque" rows="2" :disabled="verrouille"></textarea></div>
          </div>
          <div class="modal-foot">
            <button class="btn btn-ghost btn-danger" @click="supprimer">Supprimer</button>
            <button v-if="!verrouille" class="btn btn-ghost" @click="actualiser">Recalculer</button>
            <span class="spacer"></span>
            <button class="btn" @click="pdfFiche(sel)"><Icon name="pdf" :size="14" /> PDF</button>
            <template v-if="verrouille">
              <button class="btn btn-ghost" @click="devalider">Dévalider</button>
              <button v-if="!sel.paiement" class="btn btn-primary" @click="ouvrirVersement">Versé</button>
            </template>
            <button v-else class="btn btn-primary" @click="valider([sel])"><Icon name="check" :size="14" /> Valider</button>
          </div>
        </div>
      </div>
    </template>

    <!-- ═══ Récapitulatif annuel ═══ -->
    <template v-if="onglet === 'annuel'">
      <div class="toolbar">
        <select v-model="annee" style="width:110px"><option v-for="a in anneesDispo" :key="a" :value="a">{{ a }}</option></select>
        <button class="btn" @click="exporterRecap"><Icon name="download" :size="14" /> CSV</button>
        <span class="muted small">Fiches validées uniquement — base pour le décompte AVS annuel et les certificats de salaire</span>
      </div>
      <div class="panel" style="overflow-x:auto">
        <table class="table" v-if="recap.length">
          <thead><tr><th>Employé</th><th v-for="[k, l] in COLS" :key="k" class="num">{{ l }}</th></tr></thead>
          <tbody>
            <tr v-for="x in recap" :key="x.e?.id">
              <td class="strong nowrap">{{ nomEmp(x.e) }}</td>
              <td v-for="[k] in COLS" :key="k" class="num">{{ k === 'mois' ? x[k] : chf(x[k]) }}</td>
            </tr>
          </tbody>
          <tfoot><tr><td>Total</td><td v-for="[k] in COLS" :key="k" class="num">{{ k === 'mois' ? '' : chf(total(k)) }}</td></tr></tfoot>
        </table>
        <div v-else class="empty">Aucune fiche validée en {{ annee }}.</div>
      </div>
    </template>

    <template v-if="onglet === 'employes'"><Employes /></template>

    <!-- ═══ Paramètres ═══ -->
    <template v-if="onglet === 'parametres'">
      <div class="grid g2" style="align-items:start">
        <div class="panel">
          <div class="panel-head"><h2>Cotisations salarié (%)</h2></div>
          <div class="panel-body grid g2">
            <div class="field"><label class="label">AVS / AI / APG</label><input type="number" step="0.01" v-model.number="S.employe.avs" /></div>
            <div class="field"><label class="label">Assurance chômage (AC)</label><input type="number" step="0.01" v-model.number="S.employe.ac" /></div>
            <div class="field"><label class="label">Plafond AC annuel (CHF)</label><input type="number" step="100" v-model.number="S.employe.acPlafond" /></div>
            <div class="field"><label class="label">AANP</label><input type="number" step="0.01" v-model.number="S.employe.aanp" /></div>
            <div class="field"><label class="label">IJM maladie (part salarié)</label><input type="number" step="0.01" v-model.number="S.employe.ijm" /></div>
            <div class="field"><label class="label">Semaine de travail à 100 % (h)</label><input type="number" step="0.5" v-model.number="S.heuresSemaine" /></div>
          </div>
        </div>
        <div class="panel" style="margin-top:0">
          <div class="panel-head"><h2>Cotisations employeur (%)</h2></div>
          <div class="panel-body grid g2">
            <div class="field"><label class="label">AVS / AI / APG</label><input type="number" step="0.01" v-model.number="S.employeur.avs" /></div>
            <div class="field"><label class="label">Assurance chômage (AC)</label><input type="number" step="0.01" v-model.number="S.employeur.ac" /></div>
            <div class="field"><label class="label">Accidents professionnels (AAP)</label><input type="number" step="0.01" v-model.number="S.employeur.aap" /></div>
            <div class="field"><label class="label">IJM maladie (part employeur)</label><input type="number" step="0.01" v-model.number="S.employeur.ijm" /></div>
            <div class="field"><label class="label">Allocations familiales (CAF)</label><input type="number" step="0.01" v-model.number="S.employeur.caf" /></div>
            <div class="field"><label class="label">Frais d'admin. AVS (% des cotisations)</label><input type="number" step="0.1" v-model.number="S.employeur.fraisAdmin" /></div>
          </div>
        </div>
        <div class="panel span2">
          <div class="panel-head"><h2>Comptes</h2></div>
          <div class="panel-body grid g4">
            <div class="field" v-for="[k, l] in [['brut', 'Salaires bruts'], ['chargesSociales', 'Charges sociales'], ['lpp', 'Charges LPP'], ['frais', 'Frais remboursés'], ['assurances', 'Assurances sociales (dette)'], ['impotSource', 'Impôt à la source (dette)'], ['aPayer', 'Salaires nets à payer']]" :key="k">
              <label class="label">{{ l }}</label><CompteSelect v-model="S.comptes[k]" />
            </div>
          </div>
        </div>
      </div>
      <p class="hint" style="margin-top:12px">
        Valeurs par défaut 2026 (AVS 5.3 %, AC 1.1 % jusqu'à 148'200 CHF). AANP, IJM, CAF et frais d'administration varient selon ton assureur et ta caisse :
        reprends les taux de tes polices. Les taux sont figés sur chaque fiche à sa création ; « Recalculer » applique les taux actuels.
      </p>
    </template>

    <Modal v-if="versement" titre="Versement du salaire" @fermer="versement = null">
      <div class="grid g2">
        <div class="field"><label class="label">Date</label><input type="date" v-model="versement.date" /></div>
        <div class="field"><label class="label">Payé depuis</label><CompteSelect v-model="versement.compte" :types="['actif']" /></div>
      </div>
      <p class="hint" style="margin-top:10px">Si tu importes tes relevés bancaires, rapproche plutôt le virement depuis la Banque sur le compte {{ S.comptes.aPayer }} : sinon il serait compté deux fois.</p>
      <template #pied><button class="btn" @click="versement = null">Annuler</button><button class="btn btn-primary" @click="enregistrerVersement">Enregistrer</button></template>
    </Modal>
  </div>
</template>

<style scoped>
.split { grid-template-columns: minmax(0, 1fr) 460px; }
.ligne-fiche { display: grid; grid-template-columns: 1fr 110px 54px 28px; gap: 6px; align-items: center; margin-bottom: 5px; }
</style>
