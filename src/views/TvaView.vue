<script setup>
import { ref, computed } from 'vue'
import { state, creerEcriture, naviguer, toast, confirmer } from '../store.js'
import { periodesTva, decompteTva, methodeTdfn } from '../lib/compta.js'
import { chf, dateCH, today, r2, uid, telechargerCSV } from '../lib/format.js'
import Icon from '../components/Icon.vue'

const T = state.parametres.tva
const annee = ref(today().slice(0, 4))
const periodes = computed(() => periodesTva(annee.value))
const periodeId = ref(periodes.value.find((p) => p.du <= today() && p.au >= today())?.id || periodes.value[0].id)
const periode = computed(() => periodes.value.find((p) => p.id === periodeId.value) || periodes.value[0])
const d = computed(() => decompteTva(periode.value.du, periode.value.au))
const C = computed(() => d.value.chiffres)
const tdfn = computed(() => methodeTdfn(periode.value.du))
const annees = computed(() => {
  const y = +today().slice(0, 4)
  return [y + 1, y, y - 1, y - 2, y - 3].map(String)
})

const comptabilise = computed(() => state.decomptesTva.find((x) => x.periode === periode.value.id))

const comptabiliser = () => {
  const P = state.parametres.comptes
  const date = periode.value.au
  const ids = []
  const od = (debit, credit, montant, libelle) => {
    if (Math.abs(montant) < 0.005) return
    const [db, cr, m] = montant > 0 ? [debit, credit, montant] : [credit, debit, -montant]
    ids.push(creerEcriture({ date, libelle, debit: db, credit: cr, montant: r2(m) }).id)
  }
  if (tdfn.value) {
    od(P.ventes, P.decompteTva, C.value['399'], `TVA TDFN ${periode.value.libelle}`)
  } else {
    // Regroupe par compte TVA : TVA due (ventes) et impôt préalable (achats)
    const parCompte = new Map()
    for (const x of d.value.detail) {
      if (!x.def) continue
      parCompte.set(x.def.compte + '|' + x.def.type, (parCompte.get(x.def.compte + '|' + x.def.type) || 0) + x.montant)
    }
    for (const [cle, montant] of parCompte) {
      const [compte, type] = cle.split('|')
      if (type === 'vente') od(compte, P.decompteTva, montant, `Décompte TVA ${periode.value.libelle} — TVA due`)
      else od(P.decompteTva, compte, montant, `Décompte TVA ${periode.value.libelle} — impôt préalable`)
    }
  }
  state.decomptesTva.push({ id: uid(), periode: periode.value.id, date: today(), solde: d.value.solde, ecritureIds: ids })
  toast(`Décompte comptabilisé : solde ${chf(d.value.solde)} sur le compte ${P.decompteTva}.`)
}

const annulerComptabilisation = async () => {
  if (!(await confirmer({ titre: 'Annuler la comptabilisation ?', message: `Les écritures de transfert du décompte « ${periode.value.libelle} » vers le compte ${state.parametres.comptes.decompteTva} seront supprimées.`, bouton: 'Supprimer les écritures', danger: true }))) return
  const dec = comptabilise.value
  state.ecritures = state.ecritures.filter((e) => !dec.ecritureIds.includes(e.id))
  state.decomptesTva.splice(state.decomptesTva.indexOf(dec), 1)
}

const exporter = () => {
  const lignes = [['Chiffre', 'Libellé', 'Base', 'Impôt']]
  for (const l of lignesFormulaire.value) lignes.push([l.ch, l.lib, l.base != null ? l.base.toFixed(2) : '', l.impot != null ? l.impot.toFixed(2) : ''])
  lignes.push([], ['Code', 'Libellé', 'Base', 'TVA'])
  for (const x of d.value.detail) lignes.push([x.code, x.def?.libelle || '', x.base.toFixed(2), x.montant.toFixed(2)])
  telechargerCSV(`TVA_${periode.value.id}.csv`, lignes)
}

const lignesFormulaire = computed(() => {
  const c = C.value
  const l = [
    { ch: '200', lib: 'Total des contre-prestations convenues', base: c['200'] },
    { ch: '220', lib: 'Prestations exonérées (exportations…)', base: c['220'], indent: true },
    { ch: '230', lib: 'Prestations exclues du champ de l\'impôt', base: c['230'], indent: true },
    { ch: '289', lib: 'Total des déductions', base: c['289'] },
    { ch: '299', lib: 'Chiffre d\'affaires imposable', base: c['299'], fort: true },
  ]
  if (tdfn.value) {
    l.push({ ch: '322', lib: `Taux de la dette fiscale nette 1 (${c['322'].taux}%)`, base: c['322'].base, impot: c['322'].impot })
    l.push({ ch: '332', lib: `Taux de la dette fiscale nette 2 (${c['332'].taux}%)`, base: c['332'].base, impot: c['332'].impot })
  } else {
    l.push({ ch: '303', lib: 'Taux normal 8.1 %', base: c['303'].base, impot: c['303'].impot })
    l.push({ ch: '313', lib: 'Taux réduit 2.6 %', base: c['313'].base, impot: c['313'].impot })
    l.push({ ch: '343', lib: 'Taux hébergement 3.8 %', base: c['343'].base, impot: c['343'].impot })
  }
  l.push({ ch: '399', lib: 'Total de l\'impôt dû', impot: c['399'], fort: true })
  if (!tdfn.value) {
    l.push({ ch: '400', lib: 'Impôt préalable sur charges de matériel et services', impot: c['400'] })
    l.push({ ch: '405', lib: 'Impôt préalable sur investissements', impot: c['405'] })
    l.push({ ch: '479', lib: 'Total impôt préalable', impot: c['479'], fort: true })
  }
  l.push({ ch: '500', lib: 'Montant à payer', impot: c['500'], fort: true })
  l.push({ ch: '510', lib: 'Solde en faveur de l\'assujetti', impot: c['510'], fort: true })
  return l
})
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>TVA</h1>
        <div class="sub">Contre-prestations convenues · décompte {{ T.periodicite }}</div>
      </div>
      <div class="actions">
        <button class="btn" @click="exporter"><Icon name="download" :size="14" /> CSV</button>
        <button class="btn" @click="naviguer('parametres', { onglet: 'tva' })">Paramètres TVA</button>
      </div>
    </div>

    <div v-if="!T.assujetti" class="notice">L'entreprise est paramétrée comme non assujettie à la TVA.</div>
    <template v-else>
      <div class="methode-tva" @click="naviguer('parametres', { onglet: 'tva' })">
        <div>
          <div class="kpi-label">Méthode pour cette période</div>
          <div class="methode-nom">{{ tdfn ? `Taux de la dette fiscale nette — ${T.tdfnTaux1 || '?'} %${T.tdfnTaux2 ? ' / ' + T.tdfnTaux2 + ' %' : ''}` : 'Méthode effective' }}</div>
          <div class="small muted" v-if="T.methode === 'tdfn' && T.tdfnDepuis">TDFN depuis le {{ dateCH(T.tdfnDepuis) }}{{ !tdfn ? ' — cette période est encore en méthode effective' : '' }}</div>
        </div>
        <button class="btn btn-sm">Changer</button>
      </div>
      <div v-if="tdfn && !(T.tdfnTaux1 > 0)" class="notice notice-err" style="margin-bottom:14px">Taux TDFN non renseigné : la TVA due est calculée à 0. <a href="#" @click.prevent="naviguer('parametres', { onglet: 'tva' })">Le saisir</a></div>

      <div class="toolbar">
        <select v-model="annee" style="width:100px" @change="periodeId = periodes[0].id">
          <option v-for="a in annees" :key="a" :value="a">{{ a }}</option>
        </select>
        <div class="seg">
          <button v-for="p in periodes" :key="p.id" :class="{ active: p.id === periodeId }" @click="periodeId = p.id">
            {{ p.libelle.replace(' ' + annee, '') }}{{ state.decomptesTva.some((x) => x.periode === p.id) ? ' ✓' : '' }}
          </button>
        </div>
        <span class="muted">{{ dateCH(periode.du) }} – {{ dateCH(periode.au) }}</span>
      </div>

      <div class="grid g-cote">
        <div class="panel">
          <div class="panel-head"><h2>Décompte — {{ periode.libelle }}</h2></div>
          <table class="table">
            <thead><tr><th class="w1">Chiffre</th><th>Libellé</th><th class="num">Contre-prestation</th><th class="num">Impôt</th></tr></thead>
            <tbody>
              <tr v-for="l in lignesFormulaire" :key="l.ch" :class="{ strong: l.fort }">
                <td class="mono">{{ l.ch }}</td>
                <td :style="l.indent ? 'padding-left:26px' : ''">{{ l.lib }}</td>
                <td class="num">{{ l.base != null ? chf(l.base) : '' }}</td>
                <td class="num">{{ l.impot != null ? chf(l.impot) : '' }}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div>
          <div class="panel">
            <div class="panel-head"><h2>Solde</h2></div>
            <div class="panel-body">
              <div class="kpi-val" :class="{ neg: d.solde < 0 }">{{ chf(d.solde) }}</div>
              <div class="kpi-sub">{{ d.solde >= 0 ? 'À payer à l\'AFC' : 'En votre faveur' }}</div>
              <hr class="sep" />
              <template v-if="comptabilise">
                <p class="small">Comptabilisé le {{ dateCH(comptabilise.date) }} sur le compte {{ state.parametres.comptes.decompteTva }}. Le paiement à l'AFC se rapproche ensuite depuis la banque sur ce compte.</p>
                <p v-if="Math.abs(comptabilise.solde - d.solde) > 0.004" class="small neg" style="margin-top:6px">Des pièces ont changé depuis : le solde comptabilisé était {{ chf(comptabilise.solde) }}.</p>
                <button class="btn btn-sm" style="margin-top:10px" @click="annulerComptabilisation">Annuler la comptabilisation</button>
              </template>
              <template v-else>
                <p class="small muted">Transfère la TVA due et l'impôt préalable de la période sur le compte de décompte {{ state.parametres.comptes.decompteTva }}.</p>
                <button class="btn btn-primary" style="margin-top:10px" @click="comptabiliser" :disabled="!d.ecritures.length">Comptabiliser le décompte</button>
              </template>
            </div>
          </div>

          <div class="panel">
            <div class="panel-head"><h2>Par code TVA</h2></div>
            <table class="table table-compact">
              <thead><tr><th>Code</th><th class="num">Base</th><th class="num">TVA</th></tr></thead>
              <tbody>
                <tr v-for="x in d.detail" :key="x.code">
                  <td><span class="mono">{{ x.code }}</span> <span class="muted small">{{ x.def?.taux }}%</span></td>
                  <td class="num">{{ chf(x.base) }}</td>
                  <td class="num">{{ chf(x.montant) }}</td>
                </tr>
                <tr v-if="!d.detail.length"><td colspan="3" class="muted">Aucune opération.</td></tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div class="panel" v-if="d.ecritures.length" style="margin-top:16px">
        <div class="panel-head"><h2>Pièces de la période ({{ d.ecritures.length }})</h2></div>
        <table class="table table-compact">
          <thead><tr><th>Date</th><th>Pièce</th><th>Libellé</th><th>Code</th><th class="num">Base</th><th class="num">TVA</th></tr></thead>
          <tbody>
            <template v-for="e in d.ecritures" :key="e.id">
              <tr v-for="(t, i) in e.tva" :key="i">
                <td class="w1">{{ i === 0 ? dateCH(e.date) : '' }}</td>
                <td class="w1 mono">{{ i === 0 ? e.piece : '' }}</td>
                <td class="ellipsis" style="max-width:380px">{{ i === 0 ? e.libelle : '' }}</td>
                <td class="mono w1">{{ t.code }}</td>
                <td class="num">{{ chf(t.base) }}</td>
                <td class="num">{{ chf(t.montant) }}</td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
    </template>
  </div>
</template>

<style scoped>
.methode-tva { display: flex; justify-content: space-between; align-items: center; gap: 16px; padding: 14px 18px; margin-bottom: 14px; background: var(--card); border: 1px solid var(--line); border-radius: var(--radius-lg); box-shadow: var(--shadow); cursor: pointer; }
.methode-tva:hover { border-color: var(--navy-600); }
.methode-nom { font-size: 16px; font-weight: 600; margin-top: 4px; }
</style>
