<script setup>
import { computed } from 'vue'
import { state, ui, calculs, naviguer, estOuvert, contactDe, creerDocument } from '../store.js'
import { compteResultat, soldeCompte, decompteTva, periodesTva } from '../lib/compta.js'
import { chf, dateCH, today, nomContact } from '../lib/format.js'
import StatutTag from '../components/StatutTag.vue'
import Icon from '../components/Icon.vue'

const ex = computed(() => state.parametres.exercice)
const auj = today()

const resultat = computed(() => compteResultat(ex.value.debut, ex.value.fin))
const factures = computed(() => state.documents.filter((d) => d.type === 'facture' && estOuvert(d)))
const enRetard = computed(() => factures.value.filter((d) => d.echeance < auj).sort((a, b) => a.echeance.localeCompare(b.echeance)))
const debiteurs = computed(() => factures.value.reduce((s, d) => s + calculs.value.get(d.id).solde, 0))
const achatsOuverts = computed(() => state.achats.filter((a) => a.statut === 'enregistre' && Math.abs(calculs.value.get(a.id)?.solde || 0) > 0.004))
const creanciers = computed(() => achatsOuverts.value.reduce((s, a) => s + calculs.value.get(a.id).solde, 0))
const aPayer = computed(() => [...achatsOuverts.value].sort((a, b) => (a.echeance || '').localeCompare(b.echeance || '')).slice(0, 6))
const tresorerie = computed(() => state.comptesBancaires.map((b) => ({ ...b, solde: soldeCompte(b.compte) })))
const aRapprocher = computed(() => state.transactions.filter((t) => t.statut === 'ouverte'))
const devisEnCours = computed(() => state.documents.filter((d) => d.type === 'devis' && d.statut === 'envoye' && !d.factureId))

const periodeTva = computed(() => periodesTva(auj.slice(0, 4)).find((p) => p.du <= auj && p.au >= auj))
const tvaCourante = computed(() => (state.parametres.tva.assujetti && periodeTva.value ? decompteTva(periodeTva.value.du, periodeTva.value.au) : null))

const nouvelleFacture = () => naviguer('document', { id: creerDocument('facture').id })
const nouveauDevis = () => naviguer('document', { id: creerDocument('devis').id })
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>Tableau de bord</h1>
        <div class="sub">Exercice du {{ dateCH(ex.debut) }} au {{ dateCH(ex.fin) }}</div>
      </div>
      <div class="actions">
        <button class="btn" @click="nouveauDevis"><Icon name="plus" :size="14" /> Devis</button>
        <button class="btn btn-primary" @click="nouvelleFacture"><Icon name="plus" :size="14" /> Facture</button>
      </div>
    </div>

    <div v-if="ui.migration" class="notice" style="margin-bottom:16px">
      {{ ui.migration }} Vérifie les <a href="#" @click.prevent="naviguer('parametres')">paramètres</a> (adresse structurée, IBAN, TVA) avant d'émettre une facture.
      <button class="btn btn-sm btn-ghost" style="float:right" @click="ui.migration = ''">OK</button>
    </div>

    <div class="kpis">
      <div class="kpi click" @click="naviguer('compta', { onglet: 'resultat' })">
        <div class="kpi-label">Chiffre d'affaires</div>
        <div class="kpi-val">{{ chf(resultat.totalProduits) }}</div>
        <div class="kpi-sub">Produits de l'exercice</div>
      </div>
      <div class="kpi click" @click="naviguer('compta', { onglet: 'resultat' })">
        <div class="kpi-label">Résultat</div>
        <div class="kpi-val" :class="{ neg: resultat.resultat < 0 }">{{ chf(resultat.resultat) }}</div>
        <div class="kpi-sub">Charges {{ chf(resultat.totalCharges) }}</div>
      </div>
      <div class="kpi click" @click="naviguer('ventes', { onglet: 'facture', filtre: 'ouvertes' })">
        <div class="kpi-label">Débiteurs ouverts</div>
        <div class="kpi-val">{{ chf(debiteurs) }}</div>
        <div class="kpi-sub" :class="{ neg: enRetard.length }">{{ factures.length }} factures · {{ enRetard.length }} en retard</div>
      </div>
      <div class="kpi click" @click="naviguer('achats')">
        <div class="kpi-label">Créanciers ouverts</div>
        <div class="kpi-val">{{ chf(creanciers) }}</div>
        <div class="kpi-sub">{{ achatsOuverts.length }} factures fournisseurs</div>
      </div>
      <div class="kpi click" v-if="tvaCourante" @click="naviguer('tva')">
        <div class="kpi-label">TVA — {{ periodeTva.libelle }}</div>
        <div class="kpi-val">{{ chf(tvaCourante.solde) }}</div>
        <div class="kpi-sub">Estimation à ce jour</div>
      </div>
    </div>

    <div class="grid g2" style="margin-top:16px; align-items:start">
      <div>
        <div class="panel">
          <div class="panel-head"><h2>Trésorerie</h2>
            <button class="btn btn-sm" @click="naviguer('banque')">Banque</button>
          </div>
          <table class="table">
            <tbody>
              <tr v-for="b in tresorerie" :key="b.id">
                <td>{{ b.nom }} <span class="muted small mono">{{ b.compte }}</span></td>
                <td class="num strong">{{ chf(b.solde) }}</td>
              </tr>
            </tbody>
          </table>
          <div v-if="aRapprocher.length" class="panel-body" style="border-top:1px solid var(--line)">
            <a href="#" @click.prevent="naviguer('banque')">{{ aRapprocher.length }} mouvement(s) bancaire(s) à rapprocher →</a>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head"><h2>Factures fournisseurs à payer</h2></div>
          <table class="table" v-if="aPayer.length">
            <tbody>
              <tr v-for="a in aPayer" :key="a.id" class="click" @click="naviguer('achats', { id: a.id })">
                <td class="ellipsis reste" :title="nomContact(contactDe(a))">{{ nomContact(contactDe(a)) }}</td>
                <td class="nowrap" :class="{ neg: a.echeance < auj }">{{ dateCH(a.echeance) }}</td>
                <td class="num">{{ chf(calculs.get(a.id).solde) }}</td>
              </tr>
            </tbody>
          </table>
          <div v-else class="empty">Rien à payer.</div>
        </div>
      </div>

      <div>
        <div class="panel">
          <div class="panel-head"><h2>Factures en retard</h2></div>
          <table class="table" v-if="enRetard.length">
            <tbody>
              <tr v-for="d in enRetard.slice(0, 10)" :key="d.id" class="click" @click="naviguer('document', { id: d.id })">
                <td class="mono w1">{{ d.numero }}</td>
                <td class="ellipsis reste" :title="nomContact(contactDe(d))">{{ nomContact(contactDe(d)) }}</td>
                <td class="nowrap neg">{{ dateCH(d.echeance) }}</td>
                <td class="num">{{ chf(calculs.get(d.id).solde) }}</td>
              </tr>
            </tbody>
          </table>
          <div v-else class="empty">Aucune facture en retard.</div>
        </div>

        <div class="panel">
          <div class="panel-head"><h2>Devis en attente de réponse</h2></div>
          <table class="table" v-if="devisEnCours.length">
            <tbody>
              <tr v-for="d in devisEnCours.slice(0, 8)" :key="d.id" class="click" @click="naviguer('document', { id: d.id })">
                <td class="mono w1">{{ d.numero }}</td>
                <td class="ellipsis reste" :title="nomContact(contactDe(d))">{{ nomContact(contactDe(d)) }}</td>
                <td class="nowrap"><StatutTag :statut="calculs.get(d.id).statutAffiche" /></td>
                <td class="num">{{ chf(calculs.get(d.id).total) }}</td>
              </tr>
            </tbody>
          </table>
          <div v-else class="empty">Aucun devis en attente.</div>
        </div>
      </div>
    </div>
  </div>
</template>
