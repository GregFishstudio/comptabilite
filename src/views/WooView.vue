<script setup>
import { ref, computed, onMounted } from 'vue'
import { state, comptesIdx, creerEcriture, toast, naviguer, confirmer } from '../store.js'
import { testerConnexion, chargerCommandes, toutesLesCommandes, chargerProduits, majStock, debutPeriode, isoLocal, estEspeces } from '../lib/woo.js'
import { chf, dateCH, r2, telechargerCSV } from '../lib/format.js'
import CompteSelect from '../components/CompteSelect.vue'
import TvaSelect from '../components/TvaSelect.vue'
import Modal from '../components/Modal.vue'
import Icon from '../components/Icon.vue'

const W = state.woocommerce
const onglet = ref(W.url && W.consumerKey ? 'ventes' : 'config')
const ONGLETS = [['ventes', 'Ventes'], ['inventaire', 'Inventaire'], ['rapport', 'Rapport de stock'], ['config', 'Configuration']]

// ── Ventes ──────────────────────────────────────────
const PERIODES = [['jour', 'Aujourd\'hui'], ['semaine', 'Semaine'], ['mois', 'Mois'], ['annee', 'Année'], ['tout', 'Tout']]
const periode = ref('mois')
const recherche = ref('')
const page = ref(1)
const commandes = ref([])
const total = ref(0)
const pages = ref(1)
const chargement = ref(false)
const erreur = ref('')
const detail = ref(null)
const filtrePaiement = ref('')

const charger = async () => {
  chargement.value = true
  erreur.value = ''
  try {
    const d = debutPeriode(periode.value)
    const r = await chargerCommandes(W, { apres: d ? isoLocal(d) : undefined, recherche: recherche.value || undefined, page: page.value })
    commandes.value = r.data; total.value = r.total; pages.value = r.pages
  } catch (e) { erreur.value = e.message || String(e) }
  chargement.value = false
}
const choisirPeriode = (p) => { periode.value = p; page.value = 1; charger() }

const methodes = computed(() => [...new Map(commandes.value.map((o) => [o.payment_method, o.payment_method_title || o.payment_method])).entries()])
const affichees = computed(() => commandes.value.filter((o) => !filtrePaiement.value || o.payment_method === filtrePaiement.value))
const stats = computed(() => {
  const l = affichees.value
  const ca = l.reduce((s, o) => s + Number(o.total), 0)
  return {
    ca, tva: l.reduce((s, o) => s + Number(o.total_tax), 0), moyen: l.length ? ca / l.length : 0,
    especes: l.filter((o) => estEspeces(o.payment_method)).reduce((s, o) => s + Number(o.total), 0),
    autres: l.filter((o) => !estEspeces(o.payment_method)).reduce((s, o) => s + Number(o.total), 0),
  }
})
const metaArticle = (it) => (it.meta_data || []).filter((m) => !String(m.key).startsWith('_')).map((m) => m.display_value ?? m.value).filter((v) => typeof v === 'string' && v).join(' · ')

// ── Comptabilisation ────────────────────────────────
const estComptabilisee = (o) => {
  const id = W.comptabilisees[o.id]
  return id && state.ecritures.some((e) => e.id === id)
}
const comptePaiement = (o) => (estEspeces(o.payment_method) ? W.comptesPaiement[o.payment_method] || W.comptesPaiement.especes : W.comptesPaiement[o.payment_method] || W.comptesPaiement.autres)

const comptabiliserCommande = (o) => {
  if (estComptabilisee(o) || !['completed', 'processing'].includes(o.status) || !(Number(o.total) > 0)) return false
  if (!comptesIdx.value.has('1091') && comptePaiement(o) === '1091') state.comptes.push({ numero: '1091', nom: 'Encaissements en transit (cartes, en ligne)', type: 'actif', actif: true })
  const e = creerEcriture({
    date: o.date_created.slice(0, 10),
    libelle: `Boutique en ligne n° ${o.number} — ${o.payment_method_title || o.payment_method}`,
    debit: comptePaiement(o), credit: W.compteVentes, montant: r2(o.total),
    codeTva: state.parametres.tva.assujetti && Number(o.total_tax) > 0 ? W.codeTva : '',
    wooId: o.id,
  })
  W.comptabilisees[o.id] = e.id
  return true
}

const enCompta = ref(false)
const comptabiliserPeriode = async () => {
  const d = debutPeriode(periode.value)
  if (!(await confirmer({
    titre: 'Comptabiliser les commandes ?',
    message: `Toutes les commandes terminées ou en cours de la période « ${PERIODES.find((p) => p[0] === periode.value)[1].toLowerCase()} » seront passées en comptabilité. Celles déjà comptabilisées sont ignorées.`,
    bouton: 'Comptabiliser',
  }))) return
  enCompta.value = true
  try {
    const liste = await toutesLesCommandes(W, d ? isoLocal(d) : undefined)
    const n = liste.filter(comptabiliserCommande).length
    toast(n ? `${n} commande(s) comptabilisée(s).` : 'Aucune nouvelle commande à comptabiliser.')
  } catch (e) { toast(e.message || String(e), 'erreur') }
  enCompta.value = false
}

// ── Inventaire ──────────────────────────────────────
const produits = ref([...(W.produitsCache || [])])
const chargementInv = ref(false)
const filtreCat = ref('')
const rechercheInv = ref('')
const edition = ref({})

const chargerInventaire = async () => {
  chargementInv.value = true
  try {
    produits.value = await chargerProduits(W)
    // Cache allégé (champs utiles seulement)
    W.produitsCache = produits.value.map(({ id, name, sku, price, stock_quantity, manage_stock, categories }) =>
      ({ id, name, sku, price, stock_quantity, manage_stock, categories: (categories || []).map(({ id, name }) => ({ id, name })) }))
    W.produitsMaj = new Date().toISOString()
    toast(`${produits.value.length} produit(s) chargé(s).`)
  } catch (e) { toast(e.message || String(e), 'erreur') }
  chargementInv.value = false
}
const categories = computed(() => [...new Map(produits.value.flatMap((p) => p.categories || []).map((c) => [c.id, c.name])).entries()].sort((a, b) => a[1].localeCompare(b[1], 'fr')))
const produitsFiltres = computed(() => {
  const q = rechercheInv.value.toLowerCase()
  return produits.value
    .filter((p) => !filtreCat.value || (p.categories || []).some((c) => String(c.id) === filtreCat.value))
    .filter((p) => !q || p.name?.toLowerCase().includes(q) || p.sku?.toLowerCase().includes(q))
})
const valeur = (p) => (p.manage_stock ? Math.max(0, p.stock_quantity || 0) * parseFloat(p.price || 0) : 0)
const valeurStock = computed(() => produits.value.reduce((s, p) => s + valeur(p), 0))
const ruptures = computed(() => produits.value.filter((p) => p.manage_stock && (p.stock_quantity ?? 0) <= 0).length)
const faibles = computed(() => produits.value.filter((p) => p.manage_stock && (p.stock_quantity ?? 0) > 0 && p.stock_quantity <= 5).length)
const statutStock = (p) => (!p.manage_stock ? 'Non géré' : (p.stock_quantity ?? 0) <= 0 ? 'Rupture' : p.stock_quantity <= 5 ? 'Faible' : 'En stock')

const enregistrerStock = async (p) => {
  const q = Number(edition.value[p.id])
  try {
    const maj = await majStock(W, p.id, q)
    p.stock_quantity = maj.stock_quantity; p.manage_stock = true
    const c = W.produitsCache.find((x) => x.id === p.id)
    if (c) { c.stock_quantity = maj.stock_quantity; c.manage_stock = true }
    delete edition.value[p.id]
    toast(`Stock mis à jour : ${p.name}`)
  } catch (e) { toast(e.message || String(e), 'erreur') }
}

const parCategorie = computed(() => {
  const m = new Map()
  for (const p of produits.value) {
    for (const c of p.categories?.length ? p.categories : [{ id: 0, name: 'Sans catégorie' }]) {
      const x = m.get(c.id) || { nom: c.name, nb: 0, enStock: 0, valeur: 0 }
      x.nb++; x.valeur += valeur(p)
      if (p.manage_stock && p.stock_quantity > 0) x.enStock++
      m.set(c.id, x)
    }
  }
  return [...m.values()].sort((a, b) => b.valeur - a.valeur)
})
const exporterStock = () => telechargerCSV('inventaire.csv', [
  ['Produit', 'SKU', 'Catégories', 'Prix', 'Quantité', 'Valeur'],
  ...produits.value.map((p) => [p.name, p.sku, (p.categories || []).map((c) => c.name).join(', '), p.price, p.manage_stock ? p.stock_quantity : '', valeur(p).toFixed(2)]),
])
const importerCatalogue = () => {
  let n = 0
  for (const p of produits.value) {
    if (state.articles.some((a) => a.wooId === p.id)) continue
    state.articles.push({ id: crypto.randomUUID(), wooId: p.id, code: p.sku || '', libelle: p.name, unite: 'pce', prix: parseFloat(p.price || 0), codeTva: W.codeTva, compte: W.compteVentes })
    n++
  }
  toast(`${n} produit(s) ajouté(s) au catalogue.`)
}

// ── Configuration ───────────────────────────────────
const test = ref({ en: false, msg: '', err: '' })
const tester = async () => {
  test.value = { en: true, msg: '', err: '' }
  try { test.value.msg = `Connexion réussie — ${await testerConnexion(W)} produit(s).` }
  catch (e) { test.value.err = e.message || String(e) }
  test.value.en = false
}
const nouvelleMethode = ref('')
const ajouterMethode = () => { if (nouvelleMethode.value) W.comptesPaiement[nouvelleMethode.value] = W.comptesPaiement.autres; nouvelleMethode.value = '' }
const retirerMethode = (m) => { delete W.comptesPaiement[m] }
const annulerEdition = (p) => { delete edition.value[p.id] }
const imprimer = () => window.print()

onMounted(() => { if (W.url && W.consumerKey) charger() })
</script>

<template>
  <div class="page page-wide">
    <div class="page-head">
      <div>
        <h1>Boutique en ligne</h1>
        <div class="sub">WooCommerce · {{ W.url || 'non configuré' }}</div>
      </div>
      <div class="actions">
        <template v-if="onglet === 'ventes'">
          <button class="btn" @click="charger" :disabled="chargement"><Icon name="refresh" :size="14" /> Actualiser</button>
          <button class="btn btn-primary" @click="comptabiliserPeriode" :disabled="enCompta || !W.url"><Icon name="compta" :size="14" /> Comptabiliser la période</button>
        </template>
        <template v-else-if="onglet !== 'config'">
          <button class="btn" @click="exporterStock" :disabled="!produits.length"><Icon name="download" :size="14" /> CSV</button>
          <button v-if="onglet === 'rapport'" class="btn" @click="imprimer"><Icon name="print" :size="14" /> Imprimer</button>
          <button class="btn btn-primary" @click="chargerInventaire" :disabled="chargementInv"><Icon name="refresh" :size="14" /> {{ chargementInv ? 'Chargement…' : 'Charger l\'inventaire' }}</button>
        </template>
      </div>
    </div>

    <div class="tabs no-print">
      <button v-for="[id, l] in ONGLETS" :key="id" class="tab" :class="{ active: onglet === id }" @click="onglet = id">{{ l }}</button>
    </div>

    <!-- ═══ Ventes ═══ -->
    <template v-if="onglet === 'ventes'">
      <div class="toolbar">
        <div class="seg"><button v-for="[id, l] in PERIODES" :key="id" :class="{ active: periode === id }" @click="choisirPeriode(id)">{{ l }}</button></div>
        <select v-model="filtrePaiement" style="width:200px">
          <option value="">Tous les paiements</option>
          <option v-for="[id, l] in methodes" :key="id" :value="id">{{ l }}</option>
        </select>
        <input v-model="recherche" type="search" placeholder="N° de commande, client…" @keyup.enter="page = 1; charger()" />
      </div>

      <div class="kpis" style="margin-bottom:16px">
        <div class="kpi"><div class="kpi-label">Commandes</div><div class="kpi-val">{{ total }}</div></div>
        <div class="kpi"><div class="kpi-label">CA TTC</div><div class="kpi-val">{{ chf(stats.ca) }}</div><div class="kpi-sub">dont TVA {{ chf(stats.tva) }}</div></div>
        <div class="kpi"><div class="kpi-label">Panier moyen</div><div class="kpi-val">{{ chf(stats.moyen) }}</div></div>
        <div class="kpi"><div class="kpi-label">Espèces</div><div class="kpi-val">{{ chf(stats.especes) }}</div></div>
        <div class="kpi"><div class="kpi-label">Carte / en ligne</div><div class="kpi-val">{{ chf(stats.autres) }}</div></div>
      </div>

      <div v-if="erreur" class="notice notice-err" style="margin-bottom:14px">{{ erreur }}</div>

      <div class="panel">
        <table class="table" v-if="affichees.length">
          <thead><tr><th>N°</th><th>Date</th><th>Articles</th><th>Paiement</th><th class="num">Total TTC</th><th>Compta</th></tr></thead>
          <tbody>
            <tr v-for="o in affichees" :key="o.id" class="click" @click="detail = o">
              <td class="mono w1">{{ o.number }}</td>
              <td class="w1">{{ dateCH(o.date_created.slice(0, 10)) }} <span class="muted small">{{ o.date_created.slice(11, 16) }}</span></td>
              <td class="ellipsis" style="max-width:420px">{{ o.line_items.map((i) => i.name + (i.quantity > 1 ? ' ×' + i.quantity : '')).join(', ') }}</td>
              <td class="w1"><span class="tag" :class="estEspeces(o.payment_method) ? '' : 'tag-ouvert'">{{ o.payment_method_title || o.payment_method }}</span></td>
              <td class="num strong">{{ chf(o.total) }}</td>
              <td class="w1">
                <span v-if="estComptabilisee(o)" class="tag tag-paye">Comptabilisée</span>
                <span v-else-if="o.status === 'on-hold'" class="tag tag-brouillon">En attente</span>
                <button v-else class="btn btn-sm" @click.stop="comptabiliserCommande(o) && toast('Commande comptabilisée.')">Comptabiliser</button>
              </td>
            </tr>
          </tbody>
        </table>
        <div v-else class="empty">
          <template v-if="chargement">Chargement…</template>
          <template v-else-if="!W.url">Configure la connexion pour afficher les ventes. <a href="#" @click.prevent="onglet = 'config'">Configurer</a></template>
          <template v-else>Aucune vente sur cette période.</template>
        </div>
      </div>
      <div v-if="pages > 1" class="toolbar" style="justify-content:center; margin-top:12px">
        <button class="btn btn-sm" :disabled="page <= 1" @click="page--; charger()">Précédent</button>
        <span class="muted">Page {{ page }} / {{ pages }}</span>
        <button class="btn btn-sm" :disabled="page >= pages" @click="page++; charger()">Suivant</button>
      </div>
      <p class="hint" style="margin-top:12px">
        Une commande comptabilisée crée une écriture : débit {{ W.comptesPaiement.especes }} (espèces) ou {{ W.comptesPaiement.autres }} (carte / en ligne), crédit {{ W.compteVentes }}, TVA {{ W.codeTva }}.
        Le versement du prestataire de paiement se rapproche ensuite depuis la Banque sur le compte {{ W.comptesPaiement.autres }}.
      </p>
    </template>

    <!-- ═══ Inventaire ═══ -->
    <template v-if="onglet === 'inventaire'">
      <div v-if="!produits.length" class="panel"><div class="empty">Aucun produit chargé. Clique sur « Charger l'inventaire ».</div></div>
      <template v-else>
        <div class="kpis" style="margin-bottom:16px">
          <div class="kpi"><div class="kpi-label">Produits</div><div class="kpi-val">{{ produits.length }}</div><div class="kpi-sub" v-if="W.produitsMaj">Mis à jour le {{ dateCH(W.produitsMaj.slice(0, 10)) }}</div></div>
          <div class="kpi"><div class="kpi-label">Valeur de stock</div><div class="kpi-val">{{ chf(valeurStock) }}</div><div class="kpi-sub">prix de vente × quantité</div></div>
          <div class="kpi"><div class="kpi-label">Ruptures</div><div class="kpi-val" :class="{ neg: ruptures }">{{ ruptures }}</div></div>
          <div class="kpi"><div class="kpi-label">Stock faible</div><div class="kpi-val">{{ faibles }}</div><div class="kpi-sub">5 unités ou moins</div></div>
        </div>
        <div class="toolbar">
          <input v-model="rechercheInv" type="search" placeholder="Nom ou SKU…" />
          <select v-model="filtreCat" style="width:240px">
            <option value="">Toutes les catégories</option>
            <option v-for="[id, nom] in categories" :key="id" :value="String(id)">{{ nom }}</option>
          </select>
          <span class="muted">{{ produitsFiltres.length }} produit(s)</span>
          <span class="spacer"></span>
          <button class="btn btn-sm" @click="importerCatalogue">Copier dans le catalogue d'articles</button>
        </div>
        <div class="panel">
          <table class="table">
            <thead><tr><th>Produit</th><th>SKU</th><th class="num">Prix</th><th class="num">Stock</th><th class="num">Valeur</th><th>Statut</th></tr></thead>
            <tbody>
              <tr v-for="p in produitsFiltres" :key="p.id">
                <td><div class="strong">{{ p.name }}</div><div class="small muted">{{ (p.categories || []).map((c) => c.name).join(', ') }}</div></td>
                <td class="mono small">{{ p.sku || '—' }}</td>
                <td class="num">{{ chf(p.price) }}</td>
                <td class="num w1">
                  <div v-if="edition[p.id] !== undefined" style="display:flex; gap:4px; justify-content:flex-end">
                    <input type="number" min="0" v-model.number="edition[p.id]" style="width:80px; height:26px" @keyup.enter="enregistrerStock(p)" @keyup.esc="annulerEdition(p)" />
                    <button class="btn btn-sm btn-primary" @click="enregistrerStock(p)"><Icon name="check" :size="12" /></button>
                    <button class="btn btn-sm" @click="annulerEdition(p)"><Icon name="x" :size="12" /></button>
                  </div>
                  <button v-else class="btn btn-sm btn-ghost" title="Modifier le stock" @click="edition[p.id] = p.stock_quantity ?? 0">{{ p.manage_stock ? (p.stock_quantity ?? 0) : '∞' }}</button>
                </td>
                <td class="num">{{ valeur(p) ? chf(valeur(p)) : '—' }}</td>
                <td class="w1"><span class="tag" :class="{ 'tag-retard': statutStock(p) === 'Rupture', 'tag-partiel': statutStock(p) === 'Faible', 'tag-ouvert': statutStock(p) === 'En stock' }">{{ statutStock(p) }}</span></td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
    </template>

    <!-- ═══ Rapport ═══ -->
    <template v-if="onglet === 'rapport'">
      <div v-if="!produits.length" class="panel"><div class="empty">Charge l'inventaire pour générer le rapport.</div></div>
      <template v-else>
        <div class="panel">
          <div class="panel-head"><h2>Rapport d'inventaire au {{ dateCH(new Date().toISOString().slice(0, 10)) }}</h2><span class="strong num">{{ chf(valeurStock) }}</span></div>
          <table class="table">
            <thead><tr><th>Catégorie</th><th class="num">Produits</th><th class="num">En stock</th><th class="num">Valeur de stock</th><th class="num">Part</th></tr></thead>
            <tbody>
              <tr v-for="c in parCategorie" :key="c.nom">
                <td class="strong">{{ c.nom }}</td><td class="num">{{ c.nb }}</td><td class="num">{{ c.enStock }}</td>
                <td class="num">{{ chf(c.valeur) }}</td><td class="num muted">{{ valeurStock ? (c.valeur / valeurStock * 100).toFixed(1) : '0.0' }} %</td>
              </tr>
            </tbody>
            <tfoot><tr><td>Total</td><td class="num">{{ produits.length }}</td><td></td><td class="num">{{ chf(valeurStock) }}</td><td class="num">100 %</td></tr></tfoot>
          </table>
        </div>
        <div class="panel">
          <div class="panel-head"><h2>Détail</h2></div>
          <table class="table table-compact">
            <thead><tr><th>Produit</th><th>SKU</th><th class="num">Prix</th><th class="num">Quantité</th><th class="num">Valeur</th></tr></thead>
            <tbody>
              <tr v-for="p in produits" :key="p.id">
                <td>{{ p.name }}</td><td class="mono small">{{ p.sku }}</td><td class="num">{{ chf(p.price) }}</td>
                <td class="num">{{ p.manage_stock ? p.stock_quantity ?? 0 : '∞' }}</td><td class="num">{{ valeur(p) ? chf(valeur(p)) : '—' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="hint" style="margin-top:12px">La valeur est calculée au prix de vente. Pour le bilan (compte 1200), évalue le stock au prix de revient et passe une écriture de variation de stock.</p>
      </template>
    </template>

    <!-- ═══ Configuration ═══ -->
    <template v-if="onglet === 'config'">
      <div class="grid g2" style="align-items:start">
        <div class="panel">
          <div class="panel-head"><h2>Connexion</h2></div>
          <div class="panel-body grid">
            <div class="field"><label class="label">URL de la boutique</label><input type="text" v-model.trim="W.url" placeholder="https://www.ma-boutique.ch" /></div>
            <div class="field"><label class="label">Clé client (consumer key)</label><input type="text" v-model.trim="W.consumerKey" class="mono" placeholder="ck_…" /></div>
            <div class="field"><label class="label">Clé secrète (consumer secret)</label><input type="text" v-model.trim="W.consumerSecret" class="mono" placeholder="cs_…" /></div>
            <div style="display:flex; gap:8px; align-items:center">
              <button class="btn btn-primary" @click="tester" :disabled="test.en">{{ test.en ? 'Test…' : 'Tester la connexion' }}</button>
              <span v-if="test.msg" class="small" style="color:var(--navy-700)">{{ test.msg }}</span>
              <span v-if="test.err" class="small neg">{{ test.err }}</span>
            </div>
            <p class="hint">Les clés se créent dans WordPress : WooCommerce › Réglages › Avancé › API REST (droits lecture/écriture). Elles sont enregistrées uniquement sur ce poste.</p>
          </div>
        </div>
        <div class="panel" style="margin-top:0">
          <div class="panel-head"><h2>Comptabilisation</h2></div>
          <div class="panel-body grid g2">
            <div class="field"><label class="label">Compte de ventes</label><CompteSelect v-model="W.compteVentes" :types="['produit']" /></div>
            <div class="field"><label class="label">Code TVA</label><TvaSelect v-model="W.codeTva" :types="['vente']" /></div>
            <div class="field"><label class="label">Espèces (especes, cod)</label><CompteSelect v-model="W.comptesPaiement.especes" :types="['actif']" /></div>
            <div class="field"><label class="label">Autres paiements (par défaut)</label><CompteSelect v-model="W.comptesPaiement.autres" :types="['actif']" /></div>
            <template v-for="(c, m) in W.comptesPaiement" :key="m">
              <div v-if="!['especes', 'cod', 'autres'].includes(m)" class="field">
                <label class="label">Moyen « {{ m }} » <a href="#" class="small" @click.prevent="retirerMethode(m)">retirer</a></label>
                <CompteSelect v-model="W.comptesPaiement[m]" :types="['actif']" />
              </div>
            </template>
            <div class="field span2">
              <label class="label">Compte spécifique pour un moyen de paiement (identifiant WooCommerce, ex. twint, stripe)</label>
              <div style="display:flex; gap:6px">
                <input type="text" v-model.trim="nouvelleMethode" placeholder="identifiant" />
                <button class="btn" @click="ajouterMethode">Ajouter</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </template>

    <Modal v-if="detail" :titre="`Commande n° ${detail.number}`" @fermer="detail = null">
      <dl class="kv" style="margin-bottom:12px">
        <dt>Date</dt><dd>{{ dateCH(detail.date_created.slice(0, 10)) }} {{ detail.date_created.slice(11, 16) }}</dd>
        <dt>Paiement</dt><dd>{{ detail.payment_method_title || detail.payment_method }}</dd>
        <dt>Statut</dt><dd>{{ detail.status }}</dd>
        <dt v-if="detail.billing?.first_name || detail.billing?.company">Client</dt>
        <dd v-if="detail.billing?.first_name || detail.billing?.company">{{ detail.billing.company || [detail.billing.first_name, detail.billing.last_name].join(' ') }}</dd>
      </dl>
      <table class="table table-compact">
        <tbody>
          <tr v-for="it in detail.line_items" :key="it.id">
            <td>{{ it.name }}<div v-if="metaArticle(it)" class="small muted">{{ metaArticle(it) }}</div></td>
            <td class="num w1">× {{ it.quantity }}</td>
            <td class="num w1">{{ chf(Number(it.total) + Number(it.total_tax || 0)) }}</td>
          </tr>
        </tbody>
        <tfoot>
          <tr v-if="Number(detail.discount_total)"><td colspan="2">Remise</td><td class="num">−{{ chf(detail.discount_total) }}</td></tr>
          <tr><td colspan="2">Total TTC <span class="muted small">dont TVA {{ chf(detail.total_tax) }}</span></td><td class="num">{{ chf(detail.total) }}</td></tr>
        </tfoot>
      </table>
      <template #pied>
        <span v-if="estComptabilisee(detail)" class="small muted" style="margin-right:auto">Comptabilisée — <a href="#" @click.prevent="naviguer('compta')">voir le journal</a></span>
        <button class="btn" @click="detail = null">Fermer</button>
        <button v-if="!estComptabilisee(detail) && detail.status !== 'on-hold'" class="btn btn-primary" @click="comptabiliserCommande(detail); detail = null; toast('Commande comptabilisée.')">Comptabiliser</button>
      </template>
    </Modal>
  </div>
</template>
