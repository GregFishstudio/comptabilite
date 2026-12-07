<script setup>
import { ref, computed } from 'vue'
import { state, ui, naviguer, creerEcriture, nomCompte, toast, confirmer } from '../store.js'
import { journal, mouvements, grandLivre, compteResultat, bilan, typeCompte } from '../lib/compta.js'
import { chf, dateCH, today, r2, telechargerCSV } from '../lib/format.js'
import AnneesPrecedentes from '../components/AnneesPrecedentes.vue'
import CompteSelect from '../components/CompteSelect.vue'
import TvaSelect from '../components/TvaSelect.vue'
import Icon from '../components/Icon.vue'

const onglet = ref(ui.params.onglet || 'journal')
const du = ref(state.parametres.exercice.debut)
const au = ref(state.parametres.exercice.fin)
const ONGLETS = [['journal', 'Journal'], ['grandlivre', 'Grand livre'], ['balance', 'Balance'], ['resultat', 'Compte de résultat'], ['bilan', 'Bilan'], ['annees', 'Années précédentes']]

const periodes = computed(() => {
  const y = du.value.slice(0, 4)
  return [
    ['Exercice', state.parametres.exercice.debut, state.parametres.exercice.fin],
    ['T1', `${y}-01-01`, `${y}-03-31`], ['T2', `${y}-04-01`, `${y}-06-30`],
    ['T3', `${y}-07-01`, `${y}-09-30`], ['T4', `${y}-10-01`, `${y}-12-31`],
    [`${+y - 1}`, `${+y - 1}-01-01`, `${+y - 1}-12-31`],
  ]
})

// ── Journal ─────────────────────────────────────────
const rechercheJ = ref('')
const ecrituresPeriode = computed(() => {
  const q = rechercheJ.value.toLowerCase().trim()
  return journal.value
    .filter((e) => e.date >= du.value && e.date <= au.value)
    .filter((e) => !q || [e.piece, e.libelle, ...e.lignes.map((l) => l.compte)].join(' ').toLowerCase().includes(q))
    .slice().reverse()
})
const totalJournal = computed(() => r2(ecrituresPeriode.value.reduce((s, e) => s + e.lignes.reduce((t, l) => t + l.debit, 0), 0)))

const saisie = ref(null)
const nouvelleSaisie = () => { saisie.value = { date: today(), libelle: '', debit: '', credit: '', montant: null, codeTva: '' } }
const enregistrerSaisie = (garder = false) => {
  const s = saisie.value
  if (!s.debit || !s.credit || !(s.montant > 0) || !s.libelle) return toast('Date, libellé, comptes et montant sont requis.', 'erreur')
  if (s.debit === s.credit) return toast('Débit et crédit doivent être différents.', 'erreur')
  creerEcriture({ ...s, montant: r2(s.montant) })
  toast('Écriture enregistrée.')
  saisie.value = garder ? { ...s, libelle: '', montant: null } : null
}
const ecritureManuelle = (e) => state.ecritures.find((x) => x.id === e.source.id)
const modifier = ref(null)
const supprimerEcriture = async (e) => {
  if (!(await confirmer({
    titre: 'Supprimer cette écriture ?',
    message: `${e.piece} du ${dateCH(e.date)} — ${e.libelle || 'sans libellé'}`,
    details: e.lignes.map((l) => `${l.compte} ${l.debit ? 'débit ' + chf(l.debit) : 'crédit ' + chf(l.credit)}`),
    bouton: 'Supprimer', danger: true,
  }))) return
  state.ecritures.splice(state.ecritures.findIndex((x) => x.id === e.source.id), 1)
}
const ouvrirSource = (e) => {
  const s = e.source
  if (s.type === 'document') naviguer('document', { id: s.id })
  else if (s.type === 'achat') naviguer('achats', { id: s.id })
  else if (s.type === 'transaction') naviguer('banque', { transaction: s.id })
  else if (s.type === 'salaire') naviguer('salaires', { fiche: s.id })
  else modifier.value = modifier.value === s.id ? null : s.id
}
const SOURCES = { document: 'Vente', achat: 'Achat', transaction: 'Banque', ecriture: 'OD', salaire: 'Salaire' }

// ── Grand livre ─────────────────────────────────────
const compteGL = ref(state.comptesBancaires[0]?.compte || '1020')
const gl = computed(() => grandLivre(compteGL.value, du.value, au.value))
const comptesUtilises = computed(() => [...mouvements(null, au.value).keys()].sort())

// ── Balance ─────────────────────────────────────────
const balance = computed(() => {
  const mvOuv = mouvements(null, prevDay(du.value))
  const mvPer = mouvements(du.value, au.value)
  const numeros = [...new Set([...mvOuv.keys(), ...mvPer.keys()])].sort()
  const lignes = numeros.map((n) => {
    const estBilan = ['actif', 'passif'].includes(typeCompte(n))
    const ouverture = estBilan ? (mvOuv.get(n)?.solde || 0) : 0
    const p = mvPer.get(n) || { debit: 0, credit: 0 }
    return { numero: n, nom: nomCompte(n).slice(n.length + 1), ouverture, debit: p.debit, credit: p.credit, solde: r2(ouverture + p.debit - p.credit) }
  }).filter((l) => l.ouverture || l.debit || l.credit)
  const tot = lignes.reduce((t, l) => ({ debit: t.debit + l.debit, credit: t.credit + l.credit }), { debit: 0, credit: 0 })
  return { lignes, debit: r2(tot.debit), credit: r2(tot.credit) }
})
function prevDay(iso) { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() - 1); return d.toISOString().slice(0, 10) }

const resultat = computed(() => compteResultat(du.value, au.value))
const etatBilan = computed(() => bilan(state.parametres.exercice.debut <= au.value ? state.parametres.exercice.debut : du.value, au.value))

// ── Exports ─────────────────────────────────────────
const exporter = () => {
  const p = `${du.value}_${au.value}`
  if (onglet.value === 'journal') telechargerCSV(`journal_${p}.csv`, [
    ['Date', 'Pièce', 'Libellé', 'Compte', 'Débit', 'Crédit'],
    ...ecrituresPeriode.value.slice().reverse().flatMap((e) => e.lignes.map((l) => [dateCH(e.date), e.piece, e.libelle, l.compte, l.debit ? l.debit.toFixed(2) : '', l.credit ? l.credit.toFixed(2) : ''])),
  ])
  if (onglet.value === 'grandlivre') telechargerCSV(`grand-livre_${compteGL.value}_${p}.csv`, [
    ['Date', 'Pièce', 'Libellé', 'Contrepartie', 'Débit', 'Crédit', 'Solde'],
    ['', '', 'Solde à nouveau', '', '', '', gl.value.ouverture.toFixed(2)],
    ...gl.value.lignes.map((l) => [dateCH(l.date), l.piece, l.libelle, l.contrepartie, l.debit ? l.debit.toFixed(2) : '', l.credit ? l.credit.toFixed(2) : '', l.solde.toFixed(2)]),
  ])
  if (onglet.value === 'balance') telechargerCSV(`balance_${p}.csv`, [
    ['Compte', 'Libellé', 'Ouverture', 'Débit', 'Crédit', 'Solde'],
    ...balance.value.lignes.map((l) => [l.numero, l.nom, l.ouverture.toFixed(2), l.debit.toFixed(2), l.credit.toFixed(2), l.solde.toFixed(2)]),
  ])
  if (onglet.value === 'resultat') telechargerCSV(`resultat_${p}.csv`, [
    ['Compte', 'Libellé', 'Montant'],
    ['', 'PRODUITS', ''], ...resultat.value.produits.map((c) => [c.numero, c.nom, c.montant.toFixed(2)]), ['', 'Total produits', resultat.value.totalProduits.toFixed(2)],
    ['', 'CHARGES', ''], ...resultat.value.charges.map((c) => [c.numero, c.nom, c.montant.toFixed(2)]), ['', 'Total charges', resultat.value.totalCharges.toFixed(2)],
    ['', 'Résultat', resultat.value.resultat.toFixed(2)],
  ])
  if (onglet.value === 'bilan') telechargerCSV(`bilan_${au.value}.csv`, [
    ['Compte', 'Libellé', 'Montant'],
    ['', 'ACTIFS', ''], ...etatBilan.value.actifs.map((c) => [c.numero, c.nom, c.montant.toFixed(2)]), ['', 'Total actifs', etatBilan.value.totalActifs.toFixed(2)],
    ['', 'PASSIFS', ''], ...etatBilan.value.passifs.map((c) => [c.numero, c.nom, c.montant.toFixed(2)]),
    ['', 'Résultat reporté (non clôturé)', etatBilan.value.resultatAnterieur.toFixed(2)], ['', 'Résultat de l\'exercice', etatBilan.value.resultatExercice.toFixed(2)],
    ['', 'Total passifs', etatBilan.value.totalPassifs.toFixed(2)],
  ])
}
const imprimer = () => window.print()
</script>

<template>
  <div class="page page-wide">
    <div class="page-head">
      <div>
        <h1>Comptabilité</h1>
        <div class="sub">Du {{ dateCH(du) }} au {{ dateCH(au) }}</div>
      </div>
      <div class="actions no-print">
        <button class="btn" @click="imprimer"><Icon name="print" :size="14" /> Imprimer</button>
        <button v-if="onglet !== 'annees'" class="btn" @click="exporter"><Icon name="download" :size="14" /> CSV</button>
        <button class="btn btn-primary" @click="onglet = 'journal'; nouvelleSaisie()"><Icon name="plus" :size="14" /> Écriture</button>
      </div>
    </div>

    <div class="tabs no-print">
      <button v-for="[id, l] in ONGLETS" :key="id" class="tab" :class="{ active: onglet === id }" @click="onglet = id">{{ l }}</button>
    </div>

    <AnneesPrecedentes v-if="onglet === 'annees'" />

    <div v-if="onglet !== 'annees'" class="toolbar no-print">
      <template v-if="onglet !== 'bilan'">
        <input type="date" v-model="du" style="width:150px" /> <span class="muted">→</span>
      </template>
      <span v-else class="muted">Au</span>
      <input type="date" v-model="au" style="width:150px" />
      <div class="seg">
        <button v-for="[l, d, a] in periodes" :key="l" :class="{ active: du === d && au === a }" @click="du = d; au = a">{{ l }}</button>
      </div>
      <template v-if="onglet === 'journal'">
        <input v-model="rechercheJ" type="search" placeholder="Pièce, libellé, compte…" />
      </template>
      <template v-if="onglet === 'grandlivre'">
        <select v-model="compteGL" style="width:300px">
          <option v-for="n in comptesUtilises" :key="n" :value="n">{{ nomCompte(n) }}</option>
        </select>
      </template>
    </div>

    <!-- Saisie d'écriture -->
    <div v-if="saisie && onglet === 'journal'" class="panel no-print" style="margin-bottom:16px; border-color:var(--navy-700)">
      <div class="panel-head"><h2>Nouvelle écriture</h2></div>
      <div class="panel-body saisie">
        <div class="field"><label class="label">Date</label><input type="date" v-model="saisie.date" /></div>
        <div class="field" style="grid-column:span 2"><label class="label">Libellé</label><input type="text" v-model="saisie.libelle" /></div>
        <div class="field"><label class="label">Débit</label><CompteSelect v-model="saisie.debit" /></div>
        <div class="field"><label class="label">Crédit</label><CompteSelect v-model="saisie.credit" /></div>
        <div class="field"><label class="label">Montant</label><input type="number" v-model.number="saisie.montant" step="0.01" @keydown.enter="enregistrerSaisie(true)" /></div>
        <div class="field"><label class="label">TVA</label><TvaSelect v-model="saisie.codeTva" /></div>
      </div>
      <div class="modal-foot">
        <span class="hint" style="margin-right:auto">Avec un code TVA, le montant est TTC : la TVA est ventilée automatiquement sur le compte du code.</span>
        <button class="btn" @click="saisie = null">Fermer</button>
        <button class="btn" @click="enregistrerSaisie(true)">Enregistrer et continuer</button>
        <button class="btn btn-primary" @click="enregistrerSaisie(false)">Enregistrer</button>
      </div>
    </div>

    <!-- Journal -->
    <div v-if="onglet === 'journal'" class="panel">
      <table class="table journal" v-if="ecrituresPeriode.length">
        <thead><tr><th>Date</th><th>Pièce</th><th>Libellé</th><th>Compte</th><th class="num">Débit</th><th class="num">Crédit</th><th>Source</th></tr></thead>
        <tbody>
          <template v-for="e in ecrituresPeriode" :key="e.id">
            <tr v-for="(l, i) in e.lignes" :key="i" :class="{ 'first-line': i === 0 }">
              <td class="w1">{{ i === 0 ? dateCH(e.date) : '' }}</td>
              <td class="w1 mono">{{ i === 0 ? e.piece : '' }}</td>
              <td class="ellipsis" style="max-width:0; width:55%" :title="i === 0 ? e.libelle : ''">{{ i === 0 ? e.libelle : '' }}</td>
              <td class="ellipsis" style="max-width:0; width:40%" :style="l.credit ? 'padding-left:28px' : ''" :title="nomCompte(l.compte)"><span class="mono">{{ l.compte }}</span> <span class="muted small">{{ nomCompte(l.compte).slice(l.compte.length + 1) }}</span></td>
              <td class="num">{{ l.debit ? chf(l.debit) : '' }}</td>
              <td class="num">{{ l.credit ? chf(l.credit) : '' }}</td>
              <td class="w1">
                <template v-if="i === 0">
                  <a href="#" class="small" @click.prevent="ouvrirSource(e)">{{ SOURCES[e.source.type] }}</a>
                  <button v-if="e.source.type === 'ecriture'" class="btn btn-ghost btn-icon no-print" style="height:18px; margin-left:4px" @click="supprimerEcriture(e)" title="Supprimer"><Icon name="trash" :size="12" /></button>
                </template>
              </td>
            </tr>
            <tr v-if="modifier === e.source.id && ecritureManuelle(e)" class="no-print">
              <td colspan="7" style="background:var(--bg-2)">
                <div class="saisie">
                  <input type="date" v-model="ecritureManuelle(e).date" />
                  <input type="text" v-model="ecritureManuelle(e).libelle" style="grid-column:span 2" />
                  <CompteSelect v-model="ecritureManuelle(e).debit" />
                  <CompteSelect v-model="ecritureManuelle(e).credit" />
                  <input type="number" v-model.number="ecritureManuelle(e).montant" step="0.01" />
                  <TvaSelect v-model="ecritureManuelle(e).codeTva" />
                </div>
              </td>
            </tr>
          </template>
        </tbody>
        <tfoot><tr><td colspan="4">{{ ecrituresPeriode.length }} écriture(s)</td><td class="num">{{ chf(totalJournal) }}</td><td class="num">{{ chf(totalJournal) }}</td><td></td></tr></tfoot>
      </table>
      <div v-else class="empty">Aucune écriture sur la période.</div>
    </div>

    <!-- Grand livre -->
    <div v-if="onglet === 'grandlivre'" class="panel">
      <div class="panel-head"><h2>{{ nomCompte(compteGL) }}</h2></div>
      <table class="table">
        <thead><tr><th>Date</th><th>Pièce</th><th>Libellé</th><th>Contrepartie</th><th class="num">Débit</th><th class="num">Crédit</th><th class="num">Solde</th></tr></thead>
        <tbody>
          <tr><td></td><td></td><td class="muted">Solde à nouveau</td><td></td><td></td><td></td><td class="num">{{ chf(gl.ouverture) }}</td></tr>
          <tr v-for="(l, i) in gl.lignes" :key="i">
            <td class="w1">{{ dateCH(l.date) }}</td>
            <td class="w1 mono">{{ l.piece }}</td>
            <td class="ellipsis reste" :title="l.libelle">{{ l.libelle }}</td>
            <td class="mono small">{{ l.contrepartie }}</td>
            <td class="num">{{ l.debit ? chf(l.debit) : '' }}</td>
            <td class="num">{{ l.credit ? chf(l.credit) : '' }}</td>
            <td class="num">{{ chf(l.solde) }}</td>
          </tr>
        </tbody>
        <tfoot><tr><td colspan="4">Solde au {{ dateCH(au) }}</td>
          <td class="num">{{ chf(gl.lignes.reduce((s, l) => s + l.debit, 0)) }}</td>
          <td class="num">{{ chf(gl.lignes.reduce((s, l) => s + l.credit, 0)) }}</td>
          <td class="num">{{ chf(gl.cloture) }}</td></tr></tfoot>
      </table>
    </div>

    <!-- Balance -->
    <div v-if="onglet === 'balance'" class="panel">
      <table class="table">
        <thead><tr><th>Compte</th><th>Libellé</th><th class="num">Solde initial</th><th class="num">Débit</th><th class="num">Crédit</th><th class="num">Solde</th></tr></thead>
        <tbody>
          <tr v-for="l in balance.lignes" :key="l.numero" class="click" @click="compteGL = l.numero; onglet = 'grandlivre'">
            <td class="mono w1">{{ l.numero }}</td><td>{{ l.nom }}</td>
            <td class="num muted">{{ l.ouverture ? chf(l.ouverture) : '' }}</td>
            <td class="num">{{ chf(l.debit) }}</td><td class="num">{{ chf(l.credit) }}</td>
            <td class="num strong">{{ chf(l.solde) }}</td>
          </tr>
        </tbody>
        <tfoot><tr><td colspan="3">Totaux du mouvement</td><td class="num">{{ chf(balance.debit) }}</td><td class="num">{{ chf(balance.credit) }}</td>
          <td class="num" :class="{ neg: Math.abs(balance.debit - balance.credit) > 0.004 }">{{ Math.abs(balance.debit - balance.credit) > 0.004 ? 'Déséquilibre ' + chf(balance.debit - balance.credit) : 'Équilibrée' }}</td></tr></tfoot>
      </table>
    </div>

    <!-- Compte de résultat -->
    <div v-if="onglet === 'resultat'" class="grid g2" style="align-items:start">
      <div class="panel">
        <div class="panel-head"><h2>Produits</h2><span class="strong num">{{ chf(resultat.totalProduits) }}</span></div>
        <table class="table"><tbody>
          <tr v-for="c in resultat.produits" :key="c.numero" class="click" @click="compteGL = c.numero; onglet = 'grandlivre'">
            <td class="mono w1">{{ c.numero }}</td><td>{{ c.nom }}</td><td class="num">{{ chf(c.montant) }}</td>
          </tr>
        </tbody></table>
      </div>
      <div class="panel" style="margin-top:0">
        <div class="panel-head"><h2>Charges</h2><span class="strong num">{{ chf(resultat.totalCharges) }}</span></div>
        <table class="table"><tbody>
          <tr v-for="c in resultat.charges" :key="c.numero" class="click" @click="compteGL = c.numero; onglet = 'grandlivre'">
            <td class="mono w1">{{ c.numero }}</td><td>{{ c.nom }}</td><td class="num">{{ chf(c.montant) }}</td>
          </tr>
        </tbody></table>
      </div>
      <div class="panel span2 resultat-final">
        <div class="panel-head" style="border:0"><h2>{{ resultat.resultat >= 0 ? 'Bénéfice' : 'Perte' }}</h2>
          <span class="num" style="font-size:20px; font-weight:600" :class="{ neg: resultat.resultat < 0 }">{{ chf(resultat.resultat) }}</span></div>
      </div>
    </div>

    <!-- Bilan -->
    <div v-if="onglet === 'bilan'" class="grid g2" style="align-items:start">
      <div class="panel">
        <div class="panel-head"><h2>Actifs</h2><span class="strong num">{{ chf(etatBilan.totalActifs) }}</span></div>
        <table class="table"><tbody>
          <tr v-for="c in etatBilan.actifs" :key="c.numero" class="click" @click="compteGL = c.numero; onglet = 'grandlivre'">
            <td class="mono w1">{{ c.numero }}</td><td>{{ c.nom }}</td><td class="num">{{ chf(c.montant) }}</td>
          </tr>
        </tbody></table>
      </div>
      <div class="panel" style="margin-top:0">
        <div class="panel-head"><h2>Passifs</h2><span class="strong num">{{ chf(etatBilan.totalPassifs) }}</span></div>
        <table class="table"><tbody>
          <tr v-for="c in etatBilan.passifs" :key="c.numero" class="click" @click="compteGL = c.numero; onglet = 'grandlivre'">
            <td class="mono w1">{{ c.numero }}</td><td>{{ c.nom }}</td><td class="num">{{ chf(c.montant) }}</td>
          </tr>
          <tr v-if="etatBilan.resultatAnterieur"><td></td><td class="muted">Résultats antérieurs non clôturés</td><td class="num">{{ chf(etatBilan.resultatAnterieur) }}</td></tr>
          <tr><td></td><td class="strong">Résultat de l'exercice</td><td class="num strong" :class="{ neg: etatBilan.resultatExercice < 0 }">{{ chf(etatBilan.resultatExercice) }}</td></tr>
        </tbody></table>
      </div>
      <div v-if="Math.abs(etatBilan.ecart) > 0.004" class="notice notice-err span2">Le bilan présente un écart de {{ chf(etatBilan.ecart) }}. Vérifie les comptes sans type ou les soldes d'ouverture.</div>
    </div>
  </div>
</template>

<style scoped>
.saisie { display: grid; grid-template-columns: 140px 1fr 1fr 200px 200px 120px 180px; gap: 8px; align-items: end; }
.first-line td { border-top: 1px solid var(--line); }
.journal tbody tr td { border-bottom-color: transparent; padding-top: 2px; padding-bottom: 2px; }
.journal tbody tr.first-line td { padding-top: 8px; }
.resultat-final { border-color: var(--ink); }
</style>
