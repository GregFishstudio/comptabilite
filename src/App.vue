<script setup>
import { computed, onMounted } from 'vue'
import { state, ui, charger, naviguer, estOuvert } from './store.js'
import { demarrerPontKywe } from './lib/pontKywe.js'
import Icon from './components/Icon.vue'
import ConfirmDialog from './components/ConfirmDialog.vue'
import TableauView from './views/TableauView.vue'
import VentesView from './views/VentesView.vue'
import DocumentView from './views/DocumentView.vue'
import AchatsView from './views/AchatsView.vue'
import ContactsView from './views/ContactsView.vue'
import BanqueView from './views/BanqueView.vue'
import ComptaView from './views/ComptaView.vue'
import TvaView from './views/TvaView.vue'
import ParametresView from './views/ParametresView.vue'
import WooView from './views/WooView.vue'
import PointeuseView from './views/PointeuseView.vue'
import SalairesView from './views/SalairesView.vue'
import IaView from './views/IaView.vue'

onMounted(() => {
  charger()
  demarrerPontKywe().catch((e) => console.error('Pont Kywe :', e))
})

const VUES = {
  tableau: TableauView, ventes: VentesView, document: DocumentView, achats: AchatsView,
  contacts: ContactsView, banque: BanqueView, compta: ComptaView, tva: TvaView, parametres: ParametresView, boutique: WooView,
  pointeuse: PointeuseView, salaires: SalairesView, ia: IaView,
}
const vue = computed(() => VUES[ui.route] || TableauView)
const routeActive = computed(() => (ui.route === 'document' ? 'ventes' : ui.route))

const aRapprocher = computed(() => state.transactions.filter((t) => t.statut === 'ouverte').length)
const piecesEnAttente = computed(() => (state.pieces || []).filter((p) => !p.achatId && p.statut !== 'ignore').length)
const facturesOuvertes = computed(() => state.documents.filter((d) => d.type === 'facture' && estOuvert(d)).length)

const MENU = [
  { groupe: null, items: [{ id: 'tableau', label: 'Tableau de bord', icon: 'dashboard' }] },
  { groupe: 'Opérations', items: [
    { id: 'ventes', label: 'Ventes', icon: 'ventes', badge: facturesOuvertes },
    { id: 'achats', label: 'Achats', icon: 'achats' },
    { id: 'banque', label: 'Banque', icon: 'banque', badge: aRapprocher },
    { id: 'contacts', label: 'Contacts', icon: 'contacts' },
    { id: 'boutique', label: 'Boutique en ligne', icon: 'boutique', visible: () => state.woocommerce?.actif },
  ] },
  { groupe: 'Personnel', items: [
    { id: 'pointeuse', label: 'Pointeuse', icon: 'horloge', visible: () => state.modules?.pointeuse !== false },
    { id: 'salaires', label: 'Salaires', icon: 'salaire', visible: () => state.modules?.salaires !== false },
  ] },
  { groupe: 'Comptabilité', items: [
    { id: 'compta', label: 'Comptabilité', icon: 'compta' },
    { id: 'tva', label: 'TVA', icon: 'tva' },
    { id: 'ia', label: 'IA', icon: 'ia', visible: () => state.modules?.ia !== false, badge: piecesEnAttente },
  ] },
  { groupe: null, items: [{ id: 'parametres', label: 'Paramètres', icon: 'parametres' }] },
]
</script>

<template>
  <div class="app">
    <aside class="sidebar no-print">
      <div class="brand">
        <div class="brand-logo"><Icon name="fish" :size="20" /></div>
        <div class="brand-texte">
          <div class="brand-nom">Fish</div>
          <div class="brand-sub">{{ state.entreprise.nom || 'Gestion & comptabilité' }}</div>
        </div>
      </div>
      <template v-for="(g, i) in MENU" :key="i">
        <div v-if="g.groupe && g.items.some((x) => !x.visible || x.visible())" class="nav-group">{{ g.groupe }}</div>
        <button v-for="it in g.items.filter((x) => !x.visible || x.visible())" :key="it.id" class="nav-item" :class="{ active: routeActive === it.id }" @click="naviguer(it.id)">
          <Icon :name="it.icon" :size="16" />
          {{ it.label }}
          <span v-if="it.badge?.value" class="badge">{{ it.badge.value }}</span>
        </button>
      </template>
      <div class="sidebar-foot">
        <div v-if="ui.erreurSauvegarde" class="err">{{ ui.erreurSauvegarde }}</div>
        <div v-else-if="ui.sauvegarde">Enregistré à {{ ui.sauvegarde }}</div>
        <div v-else>Données locales</div>
      </div>
    </aside>

    <main class="content">
      <div v-if="!ui.pret" class="page muted">Chargement…</div>
      <component v-else :is="vue" :key="ui.route + (ui.params.id || '')" />
    </main>

    <ConfirmDialog />
    <Transition name="fade">
      <div v-if="ui.toast" class="toast" :class="ui.toast.type">{{ ui.toast.message }}</div>
    </Transition>
  </div>
</template>
