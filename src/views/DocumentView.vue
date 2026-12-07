<script setup>
import { ref, computed, watch } from 'vue'
import {
  state, ui, calculs, confirmer, documentsIdx, contactsIdx, codesTva, naviguer, toast, nouvelleLigne,
  emettreDocument, convertirEnFacture, creerAvoir, dupliquerDocument, supprimerDocument, imputerAvoir, estOuvert, contactDe,
} from '../store.js'
import { chf, dateCH, addDays, today, uid, r2, nomContact } from '../lib/format.js'
import { formaterReference } from '../lib/qrbill.js'
import { apercuNumero } from '../lib/numbering.js'
import { construirePdf, enregistrerPdf, erreursQR } from '../lib/export.js'
import { envoiConfigure, expediteur, preparerMail, envoyerDocument } from '../lib/envoi.js'
import ContactPicker from '../components/ContactPicker.vue'
import CompteSelect from '../components/CompteSelect.vue'
import TvaSelect from '../components/TvaSelect.vue'
import StatutTag from '../components/StatutTag.vue'
import Modal from '../components/Modal.vue'
import Icon from '../components/Icon.vue'

const doc = computed(() => documentsIdx.value.get(ui.params.id))
const calc = computed(() => calculs.value.get(doc.value?.id))
const deverrouille = ref(false)
const verrouille = computed(() => doc.value && doc.value.statut !== 'brouillon' && !deverrouille.value)
const TITRES = { devis: 'Devis', facture: 'Facture', avoir: 'Avoir' }
const assujetti = computed(() => state.parametres.tva.assujetti)
const afficherComptes = ref(false)

// ── Échéance ─────────────────────────────────────────
const delais = [10, 20, 30, 45, 60, 90]
const appliquerDelai = (j) => { doc.value.echeance = addDays(doc.value.date, j) }
watch(() => doc.value?.contactId, (id, ancien) => {
  if (!doc.value || doc.value.statut !== 'brouillon' || id === ancien) return
  const c = contactsIdx.value.get(id)
  if (c?.delaiPaiement) appliquerDelai(c.delaiPaiement)
})

// ── Lignes ───────────────────────────────────────────
const ajouterLigne = (extra = {}) => doc.value.lignes.push(nouvelleLigne(extra))
const ajouterTexte = () => doc.value.lignes.push({ id: uid(), type: 'texte', libelle: '' })
const supprimerLigne = (i) => doc.value.lignes.splice(i, 1)
const deplacer = (i, d) => {
  const l = doc.value.lignes
  if (i + d < 0 || i + d >= l.length) return
  ;[l[i], l[i + d]] = [l[i + d], l[i]]
}
const totalLigne = (l) => r2((Number(l.quantite) || 0) * (Number(l.prix) || 0) * (1 - (Number(l.remise) || 0) / 100))
const rows = (s) => Math.min(6, String(s || '').split('\n').length)

const articleChoisi = ref('')
const ajouterArticle = () => {
  const a = state.articles.find((x) => x.id === articleChoisi.value)
  if (!a) return
  ajouterLigne({ libelle: a.libelle, unite: a.unite, prix: a.prix, ...(a.codeTva ? { codeTva: a.codeTva } : {}), ...(a.compte ? { compte: a.compte } : {}) })
  articleChoisi.value = ''
}

// ── Raccourcis atelier ───────────────────────────────
const atelierOuvert = ref(false)
const at = state.atelier
const saisie = ref({ metal: at.metaux[0]?.id ?? null, poids: null, heures: null, pierre: at.diamants[0]?.id ?? null, nbPierres: 1 })
const ajouterMetal = () => {
  const m = at.metaux.find((x) => x.id === saisie.value.metal)
  const poids = Number(saisie.value.poids)
  if (!m || !(poids > 0)) return
  const perte = Number(at.perteMetal) || 0
  ajouterLigne({
    libelle: `${m.nom}${perte ? ` (perte ${perte}% incluse)` : ''}`,
    quantite: poids, unite: 'g', prix: r2(m.prixGramme * (1 + perte / 100)),
  })
  saisie.value.poids = null
}
const ajouterHeures = () => {
  const h = Number(saisie.value.heures)
  if (!(h > 0)) return
  ajouterLigne({ libelle: 'Travail à l\'établi', quantite: h, unite: 'h', prix: at.tauxHoraire, compte: '3400' })
  saisie.value.heures = null
}
const ajouterPierre = () => {
  const p = at.diamants.find((x) => x.id === saisie.value.pierre)
  if (!p) return
  ajouterLigne({ libelle: `${p.nom} ${p.taille}`, quantite: Number(saisie.value.nbPierres) || 1, unite: 'pce', prix: p.prix })
}

// ── Actions ──────────────────────────────────────────
const retour = () => naviguer('ventes', { onglet: doc.value?.type })

const emettre = async () => {
  const d = doc.value
  if (!d.contactId) return toast('Choisis d\'abord un client.', 'erreur')
  if (!d.lignes.some((l) => l.type !== 'texte')) return toast('Le document ne contient aucune position.', 'erreur')
  if (d.type === 'facture') {
    const err = erreursQR(d)
    if (err.length && !(await confirmer({
      titre: 'QR-facture incomplète',
      message: 'La QR-facture ne pourra pas être imprimée sur cette facture :',
      details: err,
      bouton: 'Émettre quand même',
    }))) return
  }
  emettreDocument(d)
  deverrouille.value = false
  toast(`${TITRES[d.type]} ${d.numero} émis${d.type === 'facture' ? 'e' : ''}.`)
  return true
}

const supprimer = async () => {
  const d = doc.value
  const ok = await confirmer(d.statut === 'brouillon'
    ? { titre: 'Supprimer ce brouillon ?', message: `Le brouillon de ${TITRES[d.type].toLowerCase()} sera supprimé définitivement.`, bouton: 'Supprimer', danger: true }
    : {
        titre: `Supprimer ${d.numero} ?`,
        message: 'Ce document est émis. La suppression est définitive :',
        details: [
          'ses écritures disparaissent du journal et du décompte TVA',
          'les paiements bancaires liés redeviennent « à rapprocher »',
          'pour une vraie facture envoyée à un client, préfère « Annuler » : le numéro reste dans la séquence',
        ],
        bouton: 'Supprimer définitivement', danger: true, motCle: 'SUPPRIMER',
      })
  if (!ok) return
  const type = doc.value.type
  supprimerDocument(doc.value)
  naviguer('ventes', { onglet: type })
}

const annuler = async () => {
  if (!(await confirmer({ titre: `Annuler ${doc.value.numero} ?`, message: 'Le document reste numéroté mais n\'est plus comptabilisé. Tu pourras le rétablir.', bouton: 'Annuler le document', danger: true }))) return
  doc.value.statut = 'annule'
}
const retablir = () => { doc.value.statut = doc.value.type === 'devis' ? 'envoye' : 'emis' }

const deverrouiller = async () => {
  if (await confirmer({ titre: 'Modifier un document émis ?', message: 'Toute modification change la comptabilité déjà enregistrée (journal, TVA). Si le document a déjà été envoyé, le client en a une version différente.', bouton: 'Modifier' })) deverrouille.value = true
}

const versFacture = () => {
  if (doc.value.factureId) return naviguer('document', { id: doc.value.factureId })
  naviguer('document', { id: convertirEnFacture(doc.value).id })
}
const versAvoir = () => naviguer('document', { id: creerAvoir(doc.value).id })
const dupliquer = () => naviguer('document', { id: dupliquerDocument(doc.value).id })

// ── PDF ──────────────────────────────────────────────
const apercuUrl = ref('')
const pdfEnCours = ref(false)
const apercu = async () => {
  pdfEnCours.value = true
  try {
    const pdf = await construirePdf(doc.value)
    apercuUrl.value = pdf.output('bloburl')
  } catch (e) { console.error(e); toast('Erreur de génération PDF : ' + e.message, 'erreur') }
  pdfEnCours.value = false
}
const fermerApercu = () => { URL.revokeObjectURL(apercuUrl.value); apercuUrl.value = '' }
const exporter = async () => {
  pdfEnCours.value = true
  try {
    const chemin = await enregistrerPdf(doc.value)
    if (chemin) toast('PDF enregistré.')
  } catch (e) { console.error(e); toast('Export PDF impossible : ' + (e.message || e), 'erreur') }
  pdfEnCours.value = false
}

// ── Envoi par e-mail ─────────────────────────────────
const modalMail = ref(null)
const envoiEnCours = ref(false)
const ouvrirMail = async () => {
  const d = doc.value
  if (!(await envoiConfigure())) {
    if (await confirmer({ titre: 'Boîte mail non configurée', message: 'Indique une fois ton adresse et ton mot de passe dans IA › Réglages › Boîte mail pour envoyer tes documents depuis Fish.', bouton: 'Ouvrir les réglages' })) naviguer('ia', { onglet: 'reglages' })
    return
  }
  if (d.statut === 'brouillon') {
    if (!(await confirmer({
      titre: d.type === 'devis' ? 'Valider ce devis ?' : 'Émettre ce document ?',
      message: `Il doit recevoir son numéro${d.type === 'devis' ? '' : ' et être comptabilisé'} avant l'envoi. Tu pourras relire l'e-mail ensuite.`,
      bouton: d.type === 'devis' ? 'Valider et préparer l\'e-mail' : 'Émettre et préparer l\'e-mail',
    }))) return
    if (!(await emettre())) return
  }
  modalMail.value = { ...preparerMail(d), docId: d.id, sansQR: d.type === 'facture' && erreursQR(d).length > 0 }
}
const fermerMail = () => { if (!envoiEnCours.value) modalMail.value = null }
const envoyerMail = async () => {
  if (envoiEnCours.value) return
  const m = modalMail.value
  envoiEnCours.value = true
  try {
    await envoyerDocument(documentsIdx.value.get(m.docId), m)
    modalMail.value = null
    toast(`E-mail envoyé à ${m.a}.`)
  } catch (e) { console.error(e); toast(String(e?.message || e), 'erreur') }
  envoiEnCours.value = false
}

// ── Paiements manuels ────────────────────────────────
const modalPaiement = ref(null)
const ouvrirPaiement = () => {
  modalPaiement.value = { date: today(), montant: calc.value.solde, compte: '1000', libelle: '' }
}
const enregistrerPaiement = () => {
  const p = modalPaiement.value
  if (!(p.montant > 0) || !p.compte) return
  doc.value.paiements.push({ id: uid(), date: p.date, montant: r2(p.montant), compte: p.compte, libelle: p.libelle })
  modalPaiement.value = null
}
const supprimerPaiement = async (p) => {
  if (p.source === 'banque') return naviguer('banque', { transaction: p.transactionId })
  if (!(await confirmer({ titre: 'Supprimer ce paiement ?', message: `Paiement de ${chf(p.montant)} du ${dateCH(p.date)}. Le solde de la facture augmentera d'autant.`, bouton: 'Supprimer', danger: true }))) return
  const i = doc.value.paiements.findIndex((x) => x.id === p.id)
  if (i >= 0) doc.value.paiements.splice(i, 1)
  // Imputation d'avoir : retirer aussi la contrepartie
  const lien = p.avoirId || p.factureId
  if (lien) {
    const autre = documentsIdx.value.get(lien)
    const j = autre?.paiements.findIndex((x) => (x.factureId === doc.value.id || x.avoirId === doc.value.id) && x.montant === p.montant)
    if (j >= 0) autre.paiements.splice(j, 1)
  }
}

// ── Imputation d'avoir ───────────────────────────────
const modalImputation = ref(null)
const facturesImputables = computed(() => state.documents.filter((d) => d.type === 'facture' && d.contactId === doc.value?.contactId && estOuvert(d)))
const ouvrirImputation = () => {
  const f = facturesImputables.value[0]
  modalImputation.value = { factureId: f?.id || '', montant: Math.min(calc.value.solde, f ? calculs.value.get(f.id).solde : calc.value.solde) }
}
const imputer = () => {
  const f = documentsIdx.value.get(modalImputation.value.factureId)
  if (!f || !(modalImputation.value.montant > 0)) return
  imputerAvoir(doc.value, f, modalImputation.value.montant)
  modalImputation.value = null
  toast(`Avoir imputé sur ${f.numero}.`)
}

const origine = computed(() => documentsIdx.value.get(doc.value?.origineId) || documentsIdx.value.get(doc.value?.avoirPour))
const facture = computed(() => documentsIdx.value.get(doc.value?.factureId))
const avoirs = computed(() => state.documents.filter((d) => d.avoirPour === doc.value?.id))
const numeroPrevu = computed(() => doc.value && apercuNumero(state.parametres.numerotation[doc.value.type], doc.value.date))
const comptesPaiement = computed(() => [
  { compte: '1000', nom: 'Caisse' },
  ...state.comptesBancaires.map((b) => ({ compte: b.compte, nom: b.nom })),
])
</script>

<template>
  <div class="page page-wide" v-if="doc">
    <div class="page-head">
      <div style="display:flex; gap:12px; align-items:center">
        <button class="btn btn-ghost btn-icon" @click="retour" title="Retour"><Icon name="back" /></button>
        <div>
          <h1>{{ TITRES[doc.type] }} <span class="mono">{{ doc.numero || '' }}</span>
            <StatutTag :statut="calc.statutAffiche" style="vertical-align:3px; margin-left:6px" />
          </h1>
          <div class="sub">
            <template v-if="!doc.numero">Brouillon{{ doc.creeParKywe ? ' préparé par Kywe (à vérifier)' : '' }} — recevra le numéro <span class="mono">{{ numeroPrevu }}</span> à l'émission</template>
            <template v-else-if="origine">Issu de <a href="#" @click.prevent="naviguer('document', { id: origine.id })">{{ origine.numero || 'brouillon' }}</a></template>
            <template v-else-if="deverrouille">Modification d'un document émis</template>
            <template v-else>{{ nomContact(contactDe(doc)) }}</template>
          </div>
        </div>
      </div>
      <div class="actions">
        <button class="btn btn-ghost btn-danger" @click="supprimer"><Icon name="trash" :size="14" /> Supprimer</button>
        <template v-if="doc.statut !== 'brouillon' && doc.statut !== 'annule'">
          <button v-if="!deverrouille" class="btn btn-ghost" @click="deverrouiller">Modifier</button>
          <button v-if="doc.type === 'facture' || doc.type === 'avoir'" class="btn btn-ghost" @click="annuler">Annuler</button>
        </template>
        <button v-else-if="doc.statut === 'annule'" class="btn btn-ghost" @click="retablir">Rétablir</button>
        <button class="btn btn-ghost" @click="dupliquer"><Icon name="copy" :size="14" /> Dupliquer</button>
        <button class="btn" @click="apercu" :disabled="pdfEnCours"><Icon name="eye" :size="14" /> Aperçu</button>
        <button class="btn" @click="exporter" :disabled="pdfEnCours"><Icon name="pdf" :size="14" /> PDF</button>
        <button v-if="doc.statut !== 'annule'" class="btn" @click="ouvrirMail" :disabled="pdfEnCours || deverrouille" :title="deverrouille ? 'Termine d\'abord la modification' : 'Envoyer par e-mail avec le PDF'"><Icon name="mail" :size="14" /> Envoyer</button>
        <template v-if="doc.statut === 'brouillon'">
          <button class="btn btn-primary" @click="emettre"><Icon name="check" :size="14" /> {{ doc.type === 'devis' ? 'Valider' : 'Émettre' }}</button>
        </template>
        <template v-else-if="doc.statut !== 'annule'">
          <button v-if="deverrouille" class="btn btn-primary" @click="deverrouille = false"><Icon name="check" :size="14" /> Terminer</button>
          <button v-if="doc.type === 'devis'" class="btn btn-primary" @click="versFacture">{{ doc.factureId ? 'Voir la facture' : 'Créer la facture' }}</button>
          <template v-if="doc.type === 'facture'">
            <button class="btn" @click="versAvoir">Créer un avoir</button>
            <button class="btn btn-primary" @click="ouvrirPaiement" :disabled="calc.solde <= 0">Saisir un paiement</button>
          </template>
          <button v-if="doc.type === 'avoir'" class="btn btn-primary" @click="ouvrirImputation" :disabled="calc.solde <= 0">Imputer sur une facture</button>
        </template>
      </div>
    </div>

    <div class="doc-grid">
      <!-- ── Colonne principale ── -->
      <div>
        <div class="grid g4">
          <div class="field span2">
            <label class="label">Client</label>
            <ContactPicker v-model="doc.contactId" type="client" :disabled="verrouille" />
          </div>
          <div class="field">
            <label class="label">Date</label>
            <input type="date" v-model="doc.date" :disabled="verrouille" />
          </div>
          <div class="field">
            <label class="label">{{ doc.type === 'devis' ? 'Valable jusqu\'au' : doc.type === 'facture' ? 'Échéance' : 'Date de référence' }}</label>
            <div style="display:flex; gap:4px">
              <input type="date" v-model="doc.echeance" :disabled="verrouille" />
              <select style="width:62px" :disabled="verrouille" @change="appliquerDelai($event.target.value); $event.target.value = ''">
                <option value="">j.</option>
                <option v-for="j in delais" :key="j" :value="j">{{ j }}</option>
              </select>
            </div>
          </div>
          <div class="field span2">
            <label class="label">Titre / objet</label>
            <input type="text" v-model="doc.titre" :disabled="verrouille" placeholder="ex. Bague solitaire or 18K" />
          </div>
          <div class="field" v-if="assujetti">
            <label class="label">Prix saisis</label>
            <div class="seg">
              <button :class="{ active: doc.prixTTC }" :disabled="verrouille" @click="doc.prixTTC = true">TVA incluse</button>
              <button :class="{ active: !doc.prixTTC }" :disabled="verrouille" @click="doc.prixTTC = false">Hors TVA</button>
            </div>
          </div>
          <div class="field" v-if="doc.numero && deverrouille">
            <label class="label">Numéro</label>
            <input type="text" v-model="doc.numero" class="mono" />
          </div>
          <div class="field" v-else-if="doc.type === 'facture' && doc.reference">
            <label class="label">Référence de paiement</label>
            <div class="mono small" style="padding-top:7px">{{ formaterReference(doc.reference) }}</div>
          </div>
        </div>

        <div class="field" style="margin-top:12px">
          <label class="label">Texte d'introduction</label>
          <textarea v-model="doc.introduction" :rows="rows(doc.introduction)" :disabled="verrouille" placeholder="Optionnel"></textarea>
        </div>

        <!-- Positions -->
        <div class="section-title" style="display:flex; align-items:center; justify-content:space-between">
          <span>Positions</span>
          <label class="check small" style="text-transform:none; letter-spacing:0; font-weight:400"><input type="checkbox" v-model="afficherComptes" /> Comptes de produit</label>
        </div>
        <div class="panel">
          <table class="table table-edit">
            <thead>
              <tr>
                <th class="w1"></th>
                <th>Désignation</th>
                <th class="num" style="width:80px">Qté</th>
                <th style="width:64px">Unité</th>
                <th class="num" style="width:104px">Prix</th>
                <th class="num" style="width:64px">Rem. %</th>
                <th v-if="assujetti" style="width:124px">TVA</th>
                <th v-if="afficherComptes" style="width:190px">Compte</th>
                <th class="num" style="width:100px">Total</th>
                <th class="w1"></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(l, i) in doc.lignes" :key="l.id">
                <td class="w1">
                  <div class="move" v-if="!verrouille">
                    <button class="btn btn-ghost btn-icon btn-xs" @click="deplacer(i, -1)" tabindex="-1"><Icon name="up" :size="12" /></button>
                    <button class="btn btn-ghost btn-icon btn-xs" @click="deplacer(i, 1)" tabindex="-1"><Icon name="down" :size="12" /></button>
                  </div>
                </td>
                <template v-if="l.type === 'texte'">
                  <td :colspan="(assujetti ? 7 : 6) + (afficherComptes ? 1 : 0)">
                    <textarea v-model="l.libelle" :rows="rows(l.libelle)" :disabled="verrouille" placeholder="Texte libre (titre, remarque…)" style="font-style:italic"></textarea>
                  </td>
                </template>
                <template v-else>
                  <td><textarea v-model="l.libelle" :rows="rows(l.libelle)" :disabled="verrouille" placeholder="Désignation"></textarea></td>
                  <td><input type="number" v-model.number="l.quantite" step="any" :disabled="verrouille" /></td>
                  <td><input type="text" v-model="l.unite" :disabled="verrouille" /></td>
                  <td><input type="number" v-model.number="l.prix" step="0.01" :disabled="verrouille" /></td>
                  <td><input type="number" v-model.number="l.remise" step="any" min="0" max="100" :disabled="verrouille" /></td>
                  <td v-if="assujetti"><TvaSelect v-model="l.codeTva" :types="['vente']" court :disabled="verrouille" /></td>
                  <td v-if="afficherComptes"><CompteSelect v-model="l.compte" :types="['produit']" :disabled="verrouille" /></td>
                  <td class="num strong">{{ chf(totalLigne(l)) }}</td>
                </template>
                <td class="w1">
                  <button v-if="!verrouille" class="btn btn-ghost btn-icon" @click="supprimerLigne(i)" tabindex="-1" title="Supprimer"><Icon name="x" :size="13" /></button>
                </td>
              </tr>
            </tbody>
          </table>
          <div class="lignes-actions" v-if="!verrouille">
            <button class="btn btn-sm" @click="ajouterLigne()"><Icon name="plus" :size="13" /> Position</button>
            <button class="btn btn-sm" @click="ajouterTexte"><Icon name="plus" :size="13" /> Texte</button>
            <select v-if="state.articles.length" v-model="articleChoisi" @change="ajouterArticle" style="width:220px; height:24px; font-size:12px">
              <option value="">+ Article du catalogue…</option>
              <option v-for="a in state.articles" :key="a.id" :value="a.id">{{ a.code ? a.code + ' — ' : '' }}{{ a.libelle }} ({{ chf(a.prix) }})</option>
            </select>
            <span class="spacer"></span>
            <button class="btn btn-sm btn-ghost" @click="atelierOuvert = !atelierOuvert">Atelier {{ atelierOuvert ? '▴' : '▾' }}</button>
          </div>
          <div class="atelier" v-if="atelierOuvert && !verrouille">
            <div class="at-row">
              <span class="at-label">Métal au poids</span>
              <select v-model="saisie.metal" style="width:200px">
                <option v-for="m in at.metaux" :key="m.id" :value="m.id">{{ m.nom }} — {{ chf(m.prixGramme) }}/g</option>
              </select>
              <input type="number" v-model.number="saisie.poids" placeholder="grammes" step="0.01" style="width:100px" @keydown.enter="ajouterMetal" />
              <button class="btn btn-sm" @click="ajouterMetal">Ajouter</button>
              <span class="muted small">perte {{ at.perteMetal }}% incluse dans le prix</span>
            </div>
            <div class="at-row">
              <span class="at-label">Travail à l'établi</span>
              <input type="number" v-model.number="saisie.heures" placeholder="heures" step="0.25" style="width:100px" @keydown.enter="ajouterHeures" />
              <button class="btn btn-sm" @click="ajouterHeures">Ajouter</button>
              <span class="muted small">{{ chf(at.tauxHoraire) }}/h</span>
            </div>
            <div class="at-row" v-if="at.diamants.length">
              <span class="at-label">Pierres</span>
              <select v-model="saisie.pierre" style="width:200px">
                <option v-for="p in at.diamants" :key="p.id" :value="p.id">{{ p.nom }} {{ p.taille }} — {{ chf(p.prix) }}</option>
              </select>
              <input type="number" v-model.number="saisie.nbPierres" min="1" step="1" style="width:70px" />
              <button class="btn btn-sm" @click="ajouterPierre">Ajouter</button>
            </div>
            <div class="at-row">
              <span class="at-label">Forfaits</span>
              <button class="btn btn-sm" @click="ajouterLigne({ libelle: 'Fonte cire perdue', unite: 'forfait', prix: at.cirePerdue })">Fonte cire perdue ({{ chf(at.cirePerdue) }})</button>
              <button class="btn btn-sm" @click="ajouterLigne({ libelle: 'Impression 3D (résine)', unite: 'forfait', prix: at.impression3d })">Impression 3D ({{ chf(at.impression3d) }})</button>
            </div>
          </div>
        </div>

        <div class="grid g2" style="margin-top:12px">
          <div class="field">
            <label class="label">Remise globale</label>
            <div style="display:flex; gap:6px">
              <input type="number" v-model.number="doc.remise.valeur" min="0" step="any" :disabled="verrouille" style="width:120px" />
              <div class="seg">
                <button :class="{ active: doc.remise.mode === 'pourcent' }" :disabled="verrouille" @click="doc.remise.mode = 'pourcent'">%</button>
                <button :class="{ active: doc.remise.mode === 'montant' }" :disabled="verrouille" @click="doc.remise.mode = 'montant'">{{ state.parametres.devise }}</button>
              </div>
              <label class="check" style="margin-left:12px"><input type="checkbox" v-model="doc.arrondi" :disabled="verrouille" /> Arrondi à 0.05</label>
            </div>
          </div>
        </div>

        <div class="field" style="margin-top:12px">
          <label class="label">Texte de conclusion / conditions</label>
          <textarea v-model="doc.conclusion" :rows="Math.max(2, rows(doc.conclusion))" :disabled="verrouille"></textarea>
        </div>
      </div>

      <!-- ── Colonne de droite ── -->
      <div class="sticky">
        <div class="panel">
          <div class="panel-head"><h2>Montants</h2></div>
          <div class="panel-body">
            <dl class="kv">
              <template v-if="calc.remise">
                <dt>Sous-total</dt><dd>{{ chf(calc.sousTotal) }}</dd>
                <dt>Remise</dt><dd>−{{ chf(calc.remise) }}</dd>
              </template>
              <template v-if="assujetti">
                <dt>Total hors TVA</dt><dd>{{ chf(calc.totalHT) }}</dd>
                <template v-for="g in calc.groupes" :key="g.code + g.compte">
                  <dt v-if="g.code">TVA {{ g.taux }}% <span class="muted small">{{ g.code }}</span></dt>
                  <dd v-if="g.code">{{ chf(g.tva) }}</dd>
                </template>
              </template>
              <template v-if="calc.arrondi">
                <dt>Arrondi</dt><dd>{{ chf(calc.arrondi) }}</dd>
              </template>
            </dl>
            <hr class="sep" style="border-color:var(--ink)" />
            <dl class="kv">
              <dt class="strong" style="color:var(--ink)">Total {{ state.parametres.devise }}</dt>
              <dd class="strong" style="font-size:17px">{{ chf(calc.total) }}</dd>
              <template v-if="doc.type !== 'devis' && doc.statut !== 'brouillon'">
                <dt>{{ doc.type === 'avoir' ? 'Utilisé / remboursé' : 'Payé' }}</dt><dd>{{ chf(calc.paye) }}</dd>
                <dt class="strong" style="color:var(--ink)">Solde</dt><dd class="strong" :class="{ neg: calc.statutAffiche === 'En retard' }">{{ chf(calc.solde) }}</dd>
              </template>
            </dl>
          </div>
        </div>

        <div class="panel" v-if="doc.type !== 'devis' && calc.paiements.length">
          <div class="panel-head"><h2>{{ doc.type === 'avoir' ? 'Utilisation' : 'Paiements' }}</h2></div>
          <table class="table table-compact">
            <tbody>
              <tr v-for="p in calc.paiements" :key="p.id">
                <td class="w1">{{ dateCH(p.date) }}</td>
                <td class="small ellipsis" style="max-width:150px">{{ p.source === 'banque' ? 'Banque' : p.compte ? (p.compte === '1000' ? 'Caisse' : p.compte) : '' }} {{ p.libelle }}</td>
                <td class="num">{{ chf(p.montant) }}</td>
                <td class="w1"><button class="btn btn-ghost btn-icon" :title="p.source === 'banque' ? 'Voir la transaction' : 'Supprimer'" @click="supprimerPaiement(p)"><Icon :name="p.source === 'banque' ? 'link' : 'x'" :size="13" /></button></td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="panel" v-if="doc.envois?.length">
          <div class="panel-head"><h2>Envoyé par e-mail</h2></div>
          <div class="panel-body small">
            <div v-for="(e, i) in doc.envois" :key="i" class="ellipsis" :title="`${e.a} — ${e.sujet}`"><span class="muted">{{ dateCH(e.date.slice(0, 10)) }}</span> {{ e.a }}</div>
          </div>
        </div>

        <div class="panel" v-if="facture || avoirs.length">
          <div class="panel-head"><h2>Documents liés</h2></div>
          <div class="panel-body" style="display:flex; flex-direction:column; gap:4px">
            <a v-if="facture" href="#" @click.prevent="naviguer('document', { id: facture.id })">Facture {{ facture.numero || '(brouillon)' }}</a>
            <a v-for="a in avoirs" :key="a.id" href="#" @click.prevent="naviguer('document', { id: a.id })">Avoir {{ a.numero || '(brouillon)' }}</a>
          </div>
        </div>

        <div class="panel" v-if="doc.type === 'devis' && doc.statut !== 'brouillon' && !doc.factureId">
          <div class="panel-head"><h2>Réponse du client</h2></div>
          <div class="panel-body">
            <div class="seg">
              <button :class="{ active: doc.statut === 'envoye' }" @click="doc.statut = 'envoye'">En attente</button>
              <button :class="{ active: doc.statut === 'accepte' }" @click="doc.statut = 'accepte'">Accepté</button>
              <button :class="{ active: doc.statut === 'refuse' }" @click="doc.statut = 'refuse'">Refusé</button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Aperçu PDF -->
    <Modal v-if="apercuUrl" :titre="`Aperçu — ${TITRES[doc.type]} ${doc.numero || '(brouillon)'}`" taille="xl" @fermer="fermerApercu">
      <iframe :src="apercuUrl" style="width:100%; height:100%; border:0; min-height:70vh"></iframe>
      <template #pied>
        <button class="btn" @click="fermerApercu">Fermer</button>
        <button class="btn btn-primary" @click="fermerApercu(); exporter()"><Icon name="pdf" :size="14" /> Enregistrer le PDF</button>
      </template>
    </Modal>

    <!-- Envoi par e-mail -->
    <Modal v-if="modalMail" :titre="`Envoyer ${TITRES[doc.type].toLowerCase()} ${doc.numero}`" @fermer="fermerMail">
      <div v-if="modalMail.sansQR" class="notice" style="margin-bottom:12px">Cette facture partira sans QR-facture : complète l'adresse et l'IBAN dans les paramètres.</div>
      <div class="grid">
        <div class="field"><label class="label">À</label><input type="text" v-model.trim="modalMail.a" placeholder="client@exemple.ch" autocomplete="off" /></div>
        <div class="field"><label class="label">Copie (Cc)</label><input type="text" v-model.trim="modalMail.cc" placeholder="Optionnel" autocomplete="off" /></div>
        <div class="field"><label class="label">Objet</label><input type="text" v-model="modalMail.sujet" /></div>
        <div class="field"><label class="label">Message</label><textarea v-model="modalMail.texte" rows="11"></textarea></div>
        <label class="check"><input type="checkbox" v-model="modalMail.copie" /> M'envoyer une copie</label>
      </div>
      <p class="hint" style="margin-top:10px">Le PDF est joint automatiquement. Envoyé depuis {{ expediteur() }}.</p>
      <template #pied>
        <button class="btn" @click="fermerMail" :disabled="envoiEnCours">Annuler</button>
        <button class="btn btn-primary" @click="envoyerMail" :disabled="envoiEnCours || !modalMail.a"><Icon name="mail" :size="14" /> {{ envoiEnCours ? 'Envoi…' : 'Envoyer' }}</button>
      </template>
    </Modal>

    <!-- Paiement manuel -->
    <Modal v-if="modalPaiement" titre="Saisir un paiement" @fermer="modalPaiement = null">
      <div class="grid g2">
        <div class="field"><label class="label">Date</label><input type="date" v-model="modalPaiement.date" /></div>
        <div class="field"><label class="label">Montant</label><input type="number" v-model.number="modalPaiement.montant" step="0.01" /></div>
        <div class="field span2">
          <label class="label">Encaissé sur</label>
          <select v-model="modalPaiement.compte">
            <option v-for="c in comptesPaiement" :key="c.compte + c.nom" :value="c.compte">{{ c.compte }} {{ c.nom }}</option>
          </select>
        </div>
        <div class="field span2"><label class="label">Remarque</label><input type="text" v-model="modalPaiement.libelle" placeholder="ex. TWINT, espèces" /></div>
      </div>
      <p class="hint" style="margin-top:12px">Les virements bancaires se rapprochent plutôt depuis l'onglet Banque (import camt), pour éviter un double enregistrement.</p>
      <template #pied>
        <button class="btn" @click="modalPaiement = null">Annuler</button>
        <button class="btn btn-primary" @click="enregistrerPaiement">Enregistrer</button>
      </template>
    </Modal>

    <!-- Imputation d'avoir -->
    <Modal v-if="modalImputation" titre="Imputer l'avoir sur une facture" @fermer="modalImputation = null">
      <div v-if="!facturesImputables.length" class="muted">Aucune facture ouverte pour ce client. Un remboursement se rapproche depuis l'onglet Banque.</div>
      <div v-else class="grid g2">
        <div class="field span2">
          <label class="label">Facture</label>
          <select v-model="modalImputation.factureId">
            <option v-for="f in facturesImputables" :key="f.id" :value="f.id">{{ f.numero }} — solde {{ chf(calculs.get(f.id).solde) }}</option>
          </select>
        </div>
        <div class="field"><label class="label">Montant imputé</label><input type="number" v-model.number="modalImputation.montant" step="0.01" /></div>
      </div>
      <template #pied>
        <button class="btn" @click="modalImputation = null">Annuler</button>
        <button class="btn btn-primary" @click="imputer" :disabled="!facturesImputables.length">Imputer</button>
      </template>
    </Modal>
  </div>
  <div v-else class="page">
    <div class="empty">Document introuvable. <a href="#" @click.prevent="naviguer('ventes')">Retour aux ventes</a></div>
  </div>
</template>

<style scoped>
.doc-grid { display: grid; grid-template-columns: minmax(0, 1fr) 320px; gap: 20px; align-items: start; }
.move { display: flex; flex-direction: column; }
.btn-xs { width: 18px; height: 14px; border: 0; }
.lignes-actions { display: flex; gap: 6px; align-items: center; padding: 8px 10px; border-top: 1px solid var(--line-2); }
.atelier { border-top: 1px solid var(--line); background: var(--bg-2); padding: 10px; display: flex; flex-direction: column; gap: 8px; }
.at-row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.at-label { width: 120px; font-size: 11px; font-weight: 600; color: var(--ink-2); }
.at-row input, .at-row select { height: 26px; }
.table-edit textarea { min-height: 28px; padding: 4px 6px; resize: none; }
@media (max-width: 1100px) { .doc-grid { grid-template-columns: 1fr; } .sticky { position: static; } }
</style>
