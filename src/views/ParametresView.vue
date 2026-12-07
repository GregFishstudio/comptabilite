<script setup>
import { ref, computed } from 'vue'
import { open, save } from '@tauri-apps/plugin-dialog'
import { writeTextFile, readTextFile } from '@tauri-apps/plugin-fs'
import { appLocalDataDir } from '@tauri-apps/api/path'
import {
  state, ui, toast, confirmer, restaurer, reinitialiserPlanComptable, reinitialiserCodesTva, reinitialiserNumerotation, comptesIdx,
} from '../store.js'
import { journal } from '../lib/compta.js'
import { apercuNumero, compteurActuel, definirCompteur } from '../lib/numbering.js'
import { ibanValide, estQrIban, formaterIban } from '../lib/qrbill.js'
import { today, uid, chf } from '../lib/format.js'
import { ouvrirFichier } from '../lib/export.js'
import CompteSelect from '../components/CompteSelect.vue'
import TvaSelect from '../components/TvaSelect.vue'
import Icon from '../components/Icon.vue'
import ImportExport from '../components/ImportExport.vue'

const onglet = ref(ui.params.onglet || 'entreprise')
const ONGLETS = [
  ['entreprise', 'Entreprise'], ['documents', 'Documents & numérotation'], ['tva', 'TVA'],
  ['comptes', 'Plan comptable'], ['banques', 'Banques & règles'], ['catalogue', 'Catalogue & atelier'], ['modules', 'Modules'], ['donnees', 'Import / export & sauvegarde'],
]
const E = state.entreprise
const P = state.parametres
const auj = today()
const confirmerReinit = async (message, action) => {
  if (await confirmer({ titre: 'Réinitialiser ?', message, bouton: 'Réinitialiser', danger: true })) action()
}

// ── Entreprise ──────────────────────────────────────
const inputLogo = ref(null)
const chargerLogo = (e) => {
  const f = e.target.files[0]
  e.target.value = ''
  if (!f) return
  const r = new FileReader()
  r.onload = () => { E.logo = r.result }
  r.readAsDataURL(f)
}

// ── Numérotation ────────────────────────────────────
const TYPES_NUM = [['devis', 'Devis'], ['facture', 'Factures'], ['avoir', 'Avoirs'], ['achat', 'Factures fournisseurs'], ['ecriture', 'Écritures manuelles'], ['contact', 'Contacts']]
const choisirDossier = async () => {
  const d = await open({ directory: true, title: 'Dossier des PDF' })
  if (d) P.documents.dossierPDF = d
}

// ── Méthode TVA ─────────────────────────────────────
// Taux de la dette fiscale nette en vigueur depuis 2024 (AFC)
const TAUX_TDFN = [0.1, 0.6, 1.3, 2.1, 3.0, 3.7, 4.4, 5.3, 6.2, 6.8]
const debutSemestre = () => { const d = today(); return d.slice(5, 7) <= '06' ? `${d.slice(0, 4)}-01-01` : `${d.slice(0, 4)}-07-01` }
const choisirMethode = async (m) => {
  if (P.tva.methode === m) return
  const versTdfn = m === 'tdfn'
  const depuis = P.tva.tdfnDepuis || debutSemestre()
  const ok = await confirmer({
    titre: versTdfn ? 'Passer à la méthode TDFN ?' : 'Revenir à la méthode effective ?',
    message: versTdfn
      ? `Les pièces datées du ${depuis.split('-').reverse().join('.')} ou après seront comptabilisées selon la TDFN. Les pièces antérieures et leurs décomptes ne changent pas. La date est modifiable ensuite.`
      : 'Toutes les pièces seront de nouveau comptabilisées en méthode effective, y compris celles de la période TDFN.',
    details: versTdfn ? ['décompte semestriel', 'ventes comptabilisées TTC, TVA due = CA TTC × ton taux', 'achats TVA comprise, sans impôt préalable'] : [],
    bouton: versTdfn ? 'Passer à la TDFN' : 'Revenir à la méthode effective',
  })
  if (!ok) return
  P.tva.methode = m
  if (versTdfn) { P.tva.tdfnDepuis = depuis; P.tva.periodicite = 'semestrielle' }
  else P.tva.periodicite = 'trimestrielle'
}

// ── Codes TVA ───────────────────────────────────────
const ajouterCodeTva = () => state.codesTva.push({ id: 'NOUV' + (state.codesTva.length + 1), libelle: '', taux: 8.1, type: 'vente', compte: '2200', chiffre: '303', actif: true })
const codeUtilise = (id) => state.documents.some((d) => d.lignes.some((l) => l.codeTva === id)) || state.achats.some((a) => a.lignes.some((l) => l.codeTva === id))
const supprimerCode = (i) => {
  if (codeUtilise(state.codesTva[i].id)) return toast('Code utilisé : désactive-le plutôt.', 'erreur')
  state.codesTva.splice(i, 1)
}

// ── Plan comptable ──────────────────────────────────
const rechercheCompte = ref('')
const comptesUtilises = computed(() => new Set(journal.value.flatMap((e) => e.lignes.map((l) => l.compte))))
const comptesFiltres = computed(() => {
  const q = rechercheCompte.value.toLowerCase()
  return [...state.comptes].sort((a, b) => a.numero.localeCompare(b.numero)).filter((c) => !q || (c.numero + ' ' + c.nom).toLowerCase().includes(q))
})
const nouveauCompte = ref({ numero: '', nom: '', type: 'charge' })
const ajouterCompte = () => {
  const c = nouveauCompte.value
  if (!/^\d{3,6}$/.test(c.numero) || !c.nom) return toast('Numéro (3 à 6 chiffres) et nom requis.', 'erreur')
  if (comptesIdx.value.has(c.numero)) return toast('Ce numéro existe déjà.', 'erreur')
  state.comptes.push({ ...c, actif: true })
  nouveauCompte.value = { numero: '', nom: '', type: c.type }
}
const supprimerCompte = (c) => {
  if (comptesUtilises.value.has(c.numero)) return toast('Compte mouvementé : désactive-le plutôt.', 'erreur')
  state.comptes.splice(state.comptes.indexOf(c), 1)
}
const LIBELLES_COMPTES = [
  ['debiteurs', 'Créances clients'], ['creanciers', 'Dettes fournisseurs'], ['ventes', 'Ventes (par défaut)'], ['achats', 'Achats (par défaut)'],
  ['arrondi', 'Différences d\'arrondi'], ['decompteTva', 'Décompte TVA'], ['ouverture', 'Bilan d\'ouverture'],
]

// Soldes d'ouverture
const ouverture = ref(null)
const preparerOuverture = () => {
  ouverture.value = {
    date: P.exercice.debut,
    lignes: state.comptes.filter((c) => c.type === 'actif' || c.type === 'passif').filter((c) => c.numero !== P.comptes.ouverture)
      .map((c) => ({ numero: c.numero, nom: c.nom, type: c.type, montant: null })),
  }
}
const enregistrerOuverture = () => {
  const o = ouverture.value
  let n = 0
  for (const l of o.lignes) {
    if (!l.montant) continue
    const debit = l.type === 'actif' ? l.numero : P.comptes.ouverture
    const credit = l.type === 'actif' ? P.comptes.ouverture : l.numero
    const montant = Math.abs(l.montant)
    const [d, c] = l.montant > 0 ? [debit, credit] : [credit, debit]
    state.ecritures.push({ id: uid(), numero: 'OUV', date: o.date, libelle: `Solde d'ouverture ${l.numero}`, debit: d, credit: c, montant, codeTva: '' })
    n++
  }
  ouverture.value = null
  toast(`${n} solde(s) d'ouverture enregistré(s).`)
}

// ── Banques ─────────────────────────────────────────
const ajouterBanque = () => state.comptesBancaires.push({ id: uid(), nom: 'Nouveau compte', iban: '', qrIban: '', compte: '1020' })
const supprimerBanque = (i) => {
  const b = state.comptesBancaires[i]
  if (state.transactions.some((t) => t.compteBancaireId === b.id)) return toast('Ce compte contient des mouvements importés.', 'erreur')
  state.comptesBancaires.splice(i, 1)
}

// ── Atelier : cours des métaux ──────────────────────
const SYMBOLES = [['gold', 'Or (XAU)'], ['silver', 'Argent (XAG)'], ['platinum', 'Platine (XPT)'], ['palladium', 'Palladium (XPD)']]
const coursEnCours = ref(false)
const actualiserCours = async () => {
  coursEnCours.value = true
  try {
    const [spot, fx] = await Promise.all([
      fetch('https://api.metals.live/v1/spot').then((r) => r.json()),
      fetch('https://open.er-api.com/v6/latest/USD').then((r) => r.json()),
    ])
    const usdChf = fx.rates?.CHF
    if (!usdChf) throw new Error('taux USD/CHF indisponible')
    let n = 0
    for (const m of state.atelier.metaux) {
      if (!m.symboleAPI) continue
      const e = spot.find((o) => o[m.symboleAPI] !== undefined)
      if (!e) continue
      m.prixGramme = Math.round(e[m.symboleAPI] / 31.1035 * usdChf * 100) / 100
      n++
    }
    toast(`${n} cours mis à jour.`)
  } catch (err) {
    toast('Cours indisponibles : ' + err.message, 'erreur')
  }
  coursEnCours.value = false
}

// ── Données ─────────────────────────────────────────
const exporterSauvegarde = async () => {
  const chemin = await save({ defaultPath: `sauvegarde_compta_${auj}.json`, filters: [{ name: 'JSON', extensions: ['json'] }] })
  if (!chemin) return
  await writeTextFile(chemin, JSON.stringify(state, null, 1))
  toast('Sauvegarde exportée.')
}
const importerSauvegarde = async () => {
  const chemin = await open({ filters: [{ name: 'JSON', extensions: ['json'] }] })
  if (!chemin) return
  try {
    const data = JSON.parse(await readTextFile(chemin))
    if (!(await confirmer({
      titre: 'Remplacer toutes les données ?',
      message: 'Toutes les données actuelles (contacts, documents, comptabilité, banque…) seront remplacées par le contenu de ce fichier.',
      details: ['une copie de sécurité quotidienne reste dans le dossier « sauvegardes » de l\'application', 'exporte une sauvegarde avant, par précaution'],
      bouton: 'Remplacer les données', danger: true, motCle: 'REMPLACER',
    }))) return
    restaurer(data)
    toast('Données restaurées.')
  } catch (e) {
    toast('Fichier invalide : ' + e.message, 'erreur')
  }
}
const ouvrirDossierDonnees = async () => ouvrirFichier(await appLocalDataDir())
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div><h1>Paramètres</h1><div class="sub">Tout est enregistré automatiquement.</div></div>
    </div>

    <div class="tabs">
      <button v-for="[id, l] in ONGLETS" :key="id" class="tab" :class="{ active: onglet === id }" @click="onglet = id">{{ l }}</button>
    </div>

    <!-- ═══ Entreprise ═══ -->
    <template v-if="onglet === 'entreprise'">
      <div class="grid" style="grid-template-columns: minmax(0, 1fr) 300px; align-items:start">
        <div class="panel">
          <div class="panel-head"><h2>Coordonnées</h2></div>
          <div class="panel-body grid g6">
            <div class="field span-all"><label class="label">Raison sociale</label><input type="text" v-model="E.nom" /></div>
            <div class="field" style="grid-column:span 5"><label class="label">Rue</label><input type="text" v-model="E.rue" /></div>
            <div class="field"><label class="label">N°</label><input type="text" v-model="E.numeroRue" /></div>
            <div class="field"><label class="label">Pays</label><input type="text" v-model="E.pays" maxlength="2" /></div>
            <div class="field"><label class="label">NPA</label><input type="text" v-model="E.npa" /></div>
            <div class="field" style="grid-column:span 4"><label class="label">Localité</label><input type="text" v-model="E.localite" /></div>
            <div class="field span2"><label class="label">Téléphone</label><input type="text" v-model="E.telephone" /></div>
            <div class="field span2"><label class="label">E-mail</label><input type="email" v-model="E.email" /></div>
            <div class="field span2"><label class="label">Site web</label><input type="text" v-model="E.web" /></div>
            <div class="field span3"><label class="label">N° IDE</label><input type="text" v-model="E.ide" placeholder="CHE-123.456.789" /></div>
            <div class="field span3"><label class="label">N° TVA (sur les documents)</label><input type="text" v-model="E.tvaNumero" placeholder="CHE-123.456.789 TVA" /></div>
            <p class="hint span-all">L'adresse structurée (rue, n°, NPA, localité séparés) est obligatoire sur la QR-facture depuis novembre 2025.</p>
          </div>
        </div>
        <div class="panel" style="margin-top:0">
          <div class="panel-head"><h2>Logo</h2></div>
          <div class="panel-body">
            <div class="logo-box" @click="inputLogo.click()">
              <img v-if="E.logo" :src="E.logo" alt="Logo" />
              <span v-else class="muted">Cliquer pour charger (PNG, JPG, SVG)</span>
            </div>
            <input ref="inputLogo" type="file" accept="image/*" style="display:none" @change="chargerLogo" />
            <div class="field" style="margin-top:10px">
              <label class="label">Hauteur sur le PDF : {{ E.logoHauteur }} mm</label>
              <input type="range" min="10" max="35" v-model.number="E.logoHauteur" />
            </div>
            <button v-if="E.logo" class="btn btn-sm btn-danger" style="margin-top:8px" @click="E.logo = ''">Retirer</button>
          </div>
        </div>
      </div>
      <div class="panel">
        <div class="panel-head"><h2>Exercice comptable</h2></div>
        <div class="panel-body grid g4">
          <div class="field"><label class="label">Début</label><input type="date" v-model="P.exercice.debut" /></div>
          <div class="field"><label class="label">Fin</label><input type="date" v-model="P.exercice.fin" /></div>
          <div class="field"><label class="label">Monnaie</label><input type="text" v-model="P.devise" disabled /></div>
        </div>
      </div>
    </template>

    <!-- ═══ Documents ═══ -->
    <template v-if="onglet === 'documents'">
      <div class="panel defile">
        <div class="panel-head"><h2>Numérotation</h2><button class="btn btn-sm btn-ghost" @click="confirmerReinit('Réinitialiser les formats et compteurs ?', reinitialiserNumerotation)">Réinitialiser</button></div>
        <table class="table">
          <thead><tr><th>Type</th><th>Format</th><th>Compteur</th><th class="num">Prochain numéro ({{ P.numerotation.facture.reset === 'annuel' ? auj.slice(0, 4) : '' }})</th><th>Aperçu</th></tr></thead>
          <tbody>
            <tr v-for="[k, l] in TYPES_NUM" :key="k">
              <td class="strong">{{ l }}</td>
              <td><input type="text" v-model="P.numerotation[k].format" class="mono" style="width:220px" /></td>
              <td>
                <select v-model="P.numerotation[k].reset" style="width:170px">
                  <option value="annuel">Remis à 1 chaque année</option>
                  <option value="jamais">Continu</option>
                </select>
              </td>
              <td class="num"><input type="number" min="1" style="width:90px" :value="compteurActuel(P.numerotation[k], auj)" @change="definirCompteur(P.numerotation[k], auj, $event.target.value)" /></td>
              <td class="mono">{{ apercuNumero(P.numerotation[k], auj) }}</td>
            </tr>
          </tbody>
        </table>
        <div class="panel-body hint">
          Jetons : <span class="mono">{AAAA}</span> année · <span class="mono">{AA}</span> année courte · <span class="mono">{MM}</span> mois · <span class="mono">{NNNN}</span> compteur (le nombre de N fixe la largeur).
          Les devis, factures et avoirs reçoivent leur numéro à l'émission : un brouillon supprimé ne crée pas de trou dans la séquence.
        </div>
      </div>

      <div class="panel">
        <div class="panel-head"><h2>Valeurs par défaut</h2></div>
        <div class="panel-body grid g4">
          <div class="field"><label class="label">Délai de paiement (jours)</label><input type="number" v-model.number="P.documents.delaiPaiement" /></div>
          <div class="field"><label class="label">Validité des devis (jours)</label><input type="number" v-model.number="P.documents.validiteDevis" /></div>
          <div class="field">
            <label class="label">Référence QR-facture</label>
            <select v-model="P.documents.referenceType">
              <option value="auto">Automatique (QRR si QR-IBAN, sinon RF)</option>
              <option value="QRR">Référence QR (QRR)</option>
              <option value="SCOR">Référence créancier (RF)</option>
              <option value="NON">Sans référence</option>
            </select>
          </div>
          <div class="field"><label class="label">&nbsp;</label><label class="check"><input type="checkbox" v-model="P.documents.arrondi05" /> Arrondir les totaux à 0.05</label></div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head"><h2>Textes par défaut</h2></div>
        <div class="panel-body grid g2">
          <div class="field"><label class="label">Devis — introduction</label><textarea rows="3" v-model="P.documents.textes.devisIntro"></textarea></div>
          <div class="field"><label class="label">Devis — conclusion / conditions</label><textarea rows="3" v-model="P.documents.textes.devisPied"></textarea></div>
          <div class="field"><label class="label">Facture — introduction</label><textarea rows="3" v-model="P.documents.textes.factureIntro"></textarea></div>
          <div class="field"><label class="label">Facture — conclusion / conditions de paiement</label><textarea rows="3" v-model="P.documents.textes.facturePied"></textarea></div>
          <div class="field"><label class="label">Avoir — conclusion</label><textarea rows="2" v-model="P.documents.textes.avoirPied"></textarea></div>
          <div class="field"><label class="label">Avoir — e-mail</label><textarea rows="7" v-model="P.documents.textes.avoirMail"></textarea></div>
          <div class="field"><label class="label">Devis — e-mail</label><textarea rows="7" v-model="P.documents.textes.devisMail"></textarea></div>
          <div class="field"><label class="label">Facture — e-mail</label><textarea rows="7" v-model="P.documents.textes.factureMail"></textarea></div>
          <p class="hint span-all">Dans les e-mails : <span class="mono">{{ '{numero} {titre} {montant} {date} {echeance} {client} {entreprise}' }}</span> sont remplacés automatiquement.</p>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head"><h2>Enregistrement des PDF</h2></div>
        <div class="panel-body">
          <div style="display:flex; gap:8px; align-items:center">
            <input type="text" :value="P.documents.dossierPDF" readonly placeholder="Aucun — une boîte de dialogue s'ouvre à chaque export" />
            <button class="btn" @click="choisirDossier"><Icon name="folder" :size="14" /> Choisir</button>
            <button v-if="P.documents.dossierPDF" class="btn btn-ghost" @click="P.documents.dossierPDF = ''">Effacer</button>
          </div>
          <label class="check" style="margin-top:10px"><input type="checkbox" v-model="P.documents.sousDossierClient" /> Sous-dossier par client</label>
          <p class="hint" style="margin-top:6px">Structure : <span class="mono">Dossier / Factures / {{ P.documents.sousDossierClient ? 'Client / ' : '' }}FAC-2026-0001_Client.pdf</span></p>
        </div>
      </div>
    </template>

    <!-- ═══ TVA ═══ -->
    <template v-if="onglet === 'tva'">
      <div class="panel">
        <div class="panel-head"><h2>Méthode de décompte TVA</h2>
          <label class="check"><input type="checkbox" v-model="P.tva.assujetti" /> Assujetti à la TVA</label>
        </div>
        <div v-if="P.tva.assujetti" class="panel-body">
          <div class="methodes">
            <button class="methode" :class="{ active: P.tva.methode === 'effective' }" @click="choisirMethode('effective')">
              <span class="radio"></span>
              <div><div class="strong">Méthode effective</div>
                <div class="small muted">TVA due sur les ventes moins l'impôt préalable payé sur les achats. Décompte trimestriel.</div></div>
            </button>
            <button class="methode" :class="{ active: P.tva.methode === 'tdfn' }" @click="choisirMethode('tdfn')">
              <span class="radio"></span>
              <div><div class="strong">Taux de la dette fiscale nette (TDFN) — méthode simplifiée</div>
                <div class="small muted">Tu paies un pourcentage fixe de ton chiffre d'affaires TTC, sans déduire l'impôt préalable. Décompte semestriel.</div></div>
            </button>
          </div>

          <div v-if="P.tva.methode === 'tdfn'" class="grid g4 tdfn">
            <div class="field">
              <label class="label">Ton taux TDFN (%)</label>
              <input type="number" step="0.1" min="0" v-model.number="P.tva.tdfnTaux1" list="taux-tdfn" class="taux-principal" />
              <datalist id="taux-tdfn"><option v-for="t in TAUX_TDFN" :key="t" :value="t" /></datalist>
              <span class="hint">Le taux de ta décision AFC, ex. 6.2</span>
            </div>
            <div class="field">
              <label class="label">En vigueur depuis le</label>
              <input type="date" v-model="P.tva.tdfnDepuis" />
              <span class="hint">Les pièces antérieures restent en méthode effective.</span>
            </div>
            <div class="field">
              <label class="label">2e taux TDFN (facultatif)</label>
              <input type="number" step="0.1" min="0" v-model.number="P.tva.tdfnTaux2" list="taux-tdfn" />
              <span class="hint">Seulement si l'AFC t'a accordé deux taux (activités différentes).</span>
            </div>
            <div class="field">
              <label class="label">Exemple</label>
              <div class="exemple">Vente 1'081.00 TTC → TVA due {{ chf(1081 * (Number(P.tva.tdfnTaux1) || 0) / 100) }}</div>
            </div>
            <p v-if="!(P.tva.tdfnTaux1 > 0)" class="notice notice-err span-all small">Renseigne ton taux TDFN : sans lui, la TVA due calculée est nulle.</p>
            <p class="hint span-all">
              Tes factures peuvent continuer à mentionner la TVA au taux légal (8.1 %) : c'est admis. Les achats sont comptabilisés TVA comprise, sans impôt préalable.
              La TDFN est réservée aux entreprises jusqu'à 5'024'000 CHF de chiffre d'affaires et 108'000 CHF de TVA par an, et se demande à l'AFC.
            </p>
          </div>

          <div class="grid g4" style="margin-top:16px">
            <div class="field">
              <label class="label">Périodicité du décompte</label>
              <select v-model="P.tva.periodicite">
                <option value="trimestrielle">Trimestrielle</option>
                <option value="semestrielle">Semestrielle</option>
                <option value="annuelle">Annuelle</option>
              </select>
            </div>
            <div class="field">
              <label class="label">Prix saisis par défaut</label>
              <select v-model="P.tva.prixTTC"><option :value="true">TVA incluse</option><option :value="false">Hors TVA</option></select>
            </div>
            <div class="field"><label class="label">Code par défaut — ventes</label><TvaSelect v-model="P.tva.codeVenteDefaut" :types="['vente']" /></div>
            <div class="field"><label class="label">Code par défaut — achats</label><TvaSelect v-model="P.tva.codeAchatDefaut" :types="['achat', 'invest']" /></div>
          </div>
        </div>
        <div v-else class="panel-body hint">Non assujetti : les documents ne mentionnent pas de TVA et aucun décompte n'est calculé.</div>
      </div>

      <div class="panel">
        <div class="panel-head"><h2>Codes TVA</h2>
          <div class="actions">
            <button class="btn btn-sm btn-ghost" @click="confirmerReinit('Rétablir les codes TVA par défaut ?', reinitialiserCodesTva)">Réinitialiser</button>
            <button class="btn btn-sm" @click="ajouterCodeTva"><Icon name="plus" :size="13" /> Code</button>
          </div>
        </div>
        <table class="table table-edit">
          <thead><tr><th>Code</th><th>Libellé</th><th class="num">Taux %</th><th>Type</th><th>Compte TVA</th><th>Chiffre AFC</th><th v-if="P.tva.methode === 'tdfn'">TDFN</th><th>Actif</th><th></th></tr></thead>
          <tbody>
            <tr v-for="(c, i) in state.codesTva" :key="i">
              <td style="width:90px"><input type="text" v-model="c.id" class="mono" :disabled="codeUtilise(c.id)" /></td>
              <td><input type="text" v-model="c.libelle" /></td>
              <td style="width:80px"><input type="number" step="0.1" v-model.number="c.taux" /></td>
              <td style="width:130px">
                <select v-model="c.type"><option value="vente">Ventes</option><option value="achat">Achats</option><option value="invest">Investissements</option></select>
              </td>
              <td style="width:200px"><CompteSelect v-model="c.compte" :types="['actif', 'passif']" /></td>
              <td style="width:110px">
                <select v-model="c.chiffre">
                  <template v-if="c.type === 'vente'"><option value="303">303</option><option value="313">313</option><option value="343">343</option><option value="220">220 exonéré</option><option value="230">230 exclu</option></template>
                  <template v-else><option value="400">400</option><option value="405">405</option></template>
                </select>
              </td>
              <td v-if="P.tva.methode === 'tdfn'" style="width:80px">
                <select v-if="c.type === 'vente'" :value="c.tdfn || 1" @change="c.tdfn = Number($event.target.value)"><option :value="1">Taux 1</option><option :value="2">Taux 2</option></select>
              </td>
              <td class="w1" style="text-align:center"><input type="checkbox" v-model="c.actif" /></td>
              <td class="w1"><button class="btn btn-ghost btn-icon" @click="supprimerCode(i)"><Icon name="x" :size="13" /></button></td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <!-- ═══ Plan comptable ═══ -->
    <template v-if="onglet === 'comptes'">
      <div class="panel">
        <div class="panel-head"><h2>Comptes système</h2></div>
        <div class="panel-body grid g4">
          <div class="field" v-for="[k, l] in LIBELLES_COMPTES" :key="k"><label class="label">{{ l }}</label><CompteSelect v-model="P.comptes[k]" /></div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <h2>Plan comptable ({{ state.comptes.length }})</h2>
          <div class="actions">
            <input v-model="rechercheCompte" type="search" placeholder="Rechercher…" style="width:200px; height:26px" />
            <button class="btn btn-sm" @click="preparerOuverture">Soldes d'ouverture</button>
            <button class="btn btn-sm btn-ghost" @click="confirmerReinit('Remplacer le plan comptable par le plan PME par défaut ?', reinitialiserPlanComptable)">Plan PME par défaut</button>
          </div>
        </div>
        <div class="panel-body" style="display:flex; gap:6px; border-bottom:1px solid var(--line)">
          <input type="text" v-model="nouveauCompte.numero" placeholder="N°" class="mono" style="width:90px" />
          <input type="text" v-model="nouveauCompte.nom" placeholder="Nom du compte" @keydown.enter="ajouterCompte" />
          <select v-model="nouveauCompte.type" style="width:120px"><option value="actif">Actif</option><option value="passif">Passif</option><option value="charge">Charge</option><option value="produit">Produit</option></select>
          <button class="btn" @click="ajouterCompte"><Icon name="plus" :size="14" /> Ajouter</button>
        </div>
        <table class="table table-edit">
          <thead><tr><th>N°</th><th>Nom</th><th>Type</th><th>Actif</th><th></th></tr></thead>
          <tbody>
            <tr v-for="c in comptesFiltres" :key="c.numero">
              <td class="mono w1" style="padding-left:10px">{{ c.numero }}</td>
              <td><input type="text" v-model="c.nom" /></td>
              <td style="width:130px"><select v-model="c.type"><option value="actif">Actif</option><option value="passif">Passif</option><option value="charge">Charge</option><option value="produit">Produit</option></select></td>
              <td class="w1" style="text-align:center"><input type="checkbox" v-model="c.actif" /></td>
              <td class="w1"><button class="btn btn-ghost btn-icon" @click="supprimerCompte(c)" :disabled="comptesUtilises.has(c.numero)"><Icon name="x" :size="13" /></button></td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-if="ouverture" class="modal-back" @mousedown.self="ouverture = null">
        <div class="modal modal-lg">
          <div class="modal-head"><h2>Soldes d'ouverture</h2><button class="btn btn-ghost btn-icon" @click="ouverture = null"><Icon name="x" /></button></div>
          <div class="modal-body">
            <div class="field" style="width:200px; margin-bottom:12px"><label class="label">Date</label><input type="date" v-model="ouverture.date" /></div>
            <p class="hint" style="margin-bottom:10px">Saisis les soldes au début de l'exercice (actifs = solde débiteur, passifs = solde créditeur). Contrepartie : {{ P.comptes.ouverture }}. Le total actifs doit égaler le total passifs.</p>
            <table class="table table-compact">
              <tbody>
                <tr v-for="l in ouverture.lignes" :key="l.numero">
                  <td class="mono w1">{{ l.numero }}</td><td>{{ l.nom }}</td><td class="small muted">{{ l.type }}</td>
                  <td style="width:140px"><input type="number" step="0.01" v-model.number="l.montant" /></td>
                </tr>
              </tbody>
              <tfoot>
                <tr><td colspan="3">Actifs − passifs (doit être 0)</td>
                  <td class="num">{{ chf(ouverture.lignes.reduce((s, l) => s + (l.type === 'actif' ? 1 : -1) * (l.montant || 0), 0)) }}</td></tr>
              </tfoot>
            </table>
          </div>
          <div class="modal-foot"><button class="btn" @click="ouverture = null">Annuler</button><button class="btn btn-primary" @click="enregistrerOuverture">Enregistrer</button></div>
        </div>
      </div>
    </template>

    <!-- ═══ Banques ═══ -->
    <template v-if="onglet === 'banques'">
      <div class="panel">
        <div class="panel-head"><h2>Comptes bancaires</h2><button class="btn btn-sm" @click="ajouterBanque"><Icon name="plus" :size="13" /> Compte</button></div>
        <table class="table table-edit">
          <thead><tr><th>Nom</th><th>IBAN</th><th>QR-IBAN (optionnel)</th><th>Compte comptable</th><th></th></tr></thead>
          <tbody>
            <tr v-for="(b, i) in state.comptesBancaires" :key="b.id">
              <td><input type="text" v-model="b.nom" /></td>
              <td>
                <input type="text" v-model="b.iban" class="mono" @blur="b.iban = formaterIban(b.iban)" />
                <div v-if="b.iban && !ibanValide(b.iban)" class="small neg" style="padding:0 8px">IBAN invalide</div>
              </td>
              <td>
                <input type="text" v-model="b.qrIban" class="mono" @blur="b.qrIban = formaterIban(b.qrIban)" />
                <div v-if="b.qrIban && !estQrIban(b.qrIban)" class="small neg" style="padding:0 8px">Pas un QR-IBAN</div>
              </td>
              <td style="width:220px"><CompteSelect v-model="b.compte" :types="['actif', 'passif']" /></td>
              <td class="w1"><button class="btn btn-ghost btn-icon" @click="supprimerBanque(i)"><Icon name="x" :size="13" /></button></td>
            </tr>
          </tbody>
        </table>
        <div class="panel-body hint">Le premier compte figure sur les factures (QR-facture). Avec un QR-IBAN, les factures portent une référence QR à 27 chiffres ; sinon une référence créancier RF. Les deux permettent le rapprochement automatique.</div>
      </div>

      <div class="panel">
        <div class="panel-head"><h2>Règles d'affectation bancaire</h2>
          <button class="btn btn-sm" @click="state.regles.push({ id: uid(), texte: '', sens: 'debit', compte: '', codeTva: '', libelle: '' })"><Icon name="plus" :size="13" /> Règle</button>
        </div>
        <table class="table table-edit" v-if="state.regles.length">
          <thead><tr><th>Si le texte contient</th><th>Sens</th><th>Compte</th><th>TVA</th><th>Libellé</th><th></th></tr></thead>
          <tbody>
            <tr v-for="(r, i) in state.regles" :key="r.id">
              <td><input type="text" v-model="r.texte" placeholder="ex. SWISSCOM" /></td>
              <td style="width:120px"><select v-model="r.sens"><option value="debit">Sortie</option><option value="credit">Entrée</option><option value="tous">Les deux</option></select></td>
              <td style="width:240px"><CompteSelect v-model="r.compte" /></td>
              <td style="width:180px"><TvaSelect v-model="r.codeTva" court /></td>
              <td><input type="text" v-model="r.libelle" /></td>
              <td class="w1"><button class="btn btn-ghost btn-icon" @click="state.regles.splice(i, 1)"><Icon name="x" :size="13" /></button></td>
            </tr>
          </tbody>
        </table>
        <div v-else class="panel-body hint">Aucune règle. Elles se créent aussi depuis la banque (« Mémoriser ») et s'appliquent au rapprochement automatique.</div>
      </div>
    </template>

    <!-- ═══ Catalogue & atelier ═══ -->
    <template v-if="onglet === 'catalogue'">
      <div class="panel">
        <div class="panel-head"><h2>Articles</h2>
          <button class="btn btn-sm" @click="state.articles.push({ id: uid(), code: '', libelle: '', unite: 'pce', prix: 0, codeTva: '', compte: '' })"><Icon name="plus" :size="13" /> Article</button>
        </div>
        <table class="table table-edit" v-if="state.articles.length">
          <thead><tr><th>Code</th><th>Désignation</th><th>Unité</th><th class="num">Prix</th><th>TVA</th><th>Compte</th><th></th></tr></thead>
          <tbody>
            <tr v-for="(a, i) in state.articles" :key="a.id">
              <td style="width:100px"><input type="text" v-model="a.code" class="mono" /></td>
              <td><input type="text" v-model="a.libelle" /></td>
              <td style="width:80px"><input type="text" v-model="a.unite" /></td>
              <td style="width:110px"><input type="number" step="0.01" v-model.number="a.prix" /></td>
              <td style="width:130px"><TvaSelect v-model="a.codeTva" :types="['vente']" court /></td>
              <td style="width:200px"><CompteSelect v-model="a.compte" :types="['produit']" vide="Défaut" /></td>
              <td class="w1"><button class="btn btn-ghost btn-icon" @click="state.articles.splice(i, 1)"><Icon name="x" :size="13" /></button></td>
            </tr>
          </tbody>
        </table>
        <div v-else class="panel-body hint">Aucun article. Les articles s'ajoutent en un clic dans les devis et factures.</div>
      </div>

      <div class="grid g2" style="align-items:start; margin-top:16px">
        <div class="panel">
          <div class="panel-head"><h2>Métaux (CHF / g)</h2>
            <div class="actions">
              <button class="btn btn-sm" @click="actualiserCours" :disabled="coursEnCours"><Icon name="refresh" :size="13" /> Cours du jour</button>
              <button class="btn btn-sm" @click="state.atelier.metaux.push({ id: Date.now(), nom: '', prixGramme: 0, symboleAPI: null })"><Icon name="plus" :size="13" /></button>
            </div>
          </div>
          <table class="table table-edit">
            <tbody>
              <tr v-for="(m, i) in state.atelier.metaux" :key="m.id">
                <td><input type="text" v-model="m.nom" /></td>
                <td style="width:100px"><input type="number" step="0.01" v-model.number="m.prixGramme" /></td>
                <td style="width:140px"><select v-model="m.symboleAPI"><option :value="null">Manuel</option><option v-for="[v, l] in SYMBOLES" :key="v" :value="v">{{ l }}</option></select></td>
                <td class="w1"><button class="btn btn-ghost btn-icon" @click="state.atelier.metaux.splice(i, 1)"><Icon name="x" :size="13" /></button></td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="panel" style="margin-top:0">
          <div class="panel-head"><h2>Forfaits atelier</h2></div>
          <div class="panel-body grid g2">
            <div class="field"><label class="label">Taux horaire (CHF/h)</label><input type="number" v-model.number="state.atelier.tauxHoraire" /></div>
            <div class="field"><label class="label">Perte métal (%)</label><input type="number" step="0.5" v-model.number="state.atelier.perteMetal" /></div>
            <div class="field"><label class="label">Fonte cire perdue</label><input type="number" step="0.5" v-model.number="state.atelier.cirePerdue" /></div>
            <div class="field"><label class="label">Impression 3D</label><input type="number" step="0.5" v-model.number="state.atelier.impression3d" /></div>
          </div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head"><h2>Pierres</h2>
          <button class="btn btn-sm" @click="state.atelier.diamants.push({ id: Date.now(), nom: 'Diamant', taille: '', prix: 0 })"><Icon name="plus" :size="13" /> Pierre</button>
        </div>
        <table class="table table-edit" v-if="state.atelier.diamants.length">
          <tbody>
            <tr v-for="(p, i) in state.atelier.diamants" :key="p.id">
              <td><input type="text" v-model="p.nom" /></td>
              <td style="width:140px"><input type="text" v-model="p.taille" placeholder="taille" /></td>
              <td style="width:120px"><input type="number" step="0.5" v-model.number="p.prix" /></td>
              <td class="w1"><button class="btn btn-ghost btn-icon" @click="state.atelier.diamants.splice(i, 1)"><Icon name="x" :size="13" /></button></td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <!-- ═══ Données ═══ -->
    <!-- ═══ Modules ═══ -->
    <template v-if="onglet === 'modules'">
      <div class="panel">
        <div class="panel-head"><h2>Modules optionnels</h2></div>
        <div class="panel-body">
          <label class="check"><input type="checkbox" v-model="state.woocommerce.actif" /> <strong>Boutique en ligne (WooCommerce)</strong></label>
          <p class="hint" style="margin:6px 0 0 22px">Ventes et caisse de la boutique, inventaire et stock, rapport de stock, comptabilisation des commandes. Ajoute l'entrée « Boutique en ligne » au menu.</p>
          <hr class="sep" />
          <label class="check"><input type="checkbox" v-model="state.modules.pointeuse" /> <strong>Pointeuse</strong></label>
          <p class="hint" style="margin:6px 0 0 22px">Pointage arrivée / départ, feuilles de temps, absences, soldes d'heures et de vacances.</p>
          <hr class="sep" />
          <label class="check"><input type="checkbox" v-model="state.modules.ia" /> <strong>IA</strong></label>
          <p class="hint" style="margin:6px 0 0 22px">Lecture des tickets et factures (PDF, photos), contrôle et révision de la comptabilité, aide au bouclement, questions. Avec l'IA locale de Kywe (confidentiel) ou Claude (clé API Anthropic).</p>
          <hr class="sep" />
          <label class="check"><input type="checkbox" v-model="state.modules.salaires" /> <strong>Salaires</strong></label>
          <p class="hint" style="margin:6px 0 0 22px">Fiches de salaire (AVS, AC, AANP, IJM, LPP, impôt à la source), PDF, comptabilisation, récapitulatif annuel.</p>
          <hr class="sep" />
          <label class="check"><input type="checkbox" v-model="state.modules.kywe" /> <strong>Connexion à Kywe</strong></label>
          <p class="hint" style="margin:6px 0 0 22px">L'assistant Kywe (app installée sur ce PC) peut chercher vos contacts et documents, et préparer des devis, factures et factures fournisseurs <strong>en brouillon</strong>. Il n'émet rien : la validation reste dans Fish. Seule l'IA locale de Kywe y a accès, sauf autorisation dans IA › Réglages.</p>
        </div>
      </div>
    </template>

    <template v-if="onglet === 'donnees'">
      <ImportExport />
      <div class="panel">
        <div class="panel-head"><h2>Sauvegarde</h2></div>
        <div class="panel-body">
          <p>Les données sont enregistrées automatiquement dans <span class="mono">compta_data.json</span> (dossier de l'application). Une copie de sécurité est conservée chaque jour de la semaine et chaque mois dans le sous-dossier <span class="mono">sauvegardes</span>.</p>
          <div class="actions" style="margin-top:12px">
            <button class="btn btn-primary" @click="exporterSauvegarde"><Icon name="download" :size="14" /> Exporter une sauvegarde</button>
            <button class="btn" @click="importerSauvegarde"><Icon name="upload" :size="14" /> Restaurer depuis un fichier</button>
            <button class="btn btn-ghost" @click="ouvrirDossierDonnees"><Icon name="folder" :size="14" /> Ouvrir le dossier</button>
          </div>
        </div>
      </div>
      <div class="panel">
        <div class="panel-head"><h2>Contenu</h2></div>
        <div class="panel-body">
          <dl class="kv" style="max-width:360px">
            <dt>Contacts</dt><dd>{{ state.contacts.length }}</dd>
            <dt>Documents de vente</dt><dd>{{ state.documents.length }}</dd>
            <dt>Factures fournisseurs</dt><dd>{{ state.achats.length }}</dd>
            <dt>Mouvements bancaires</dt><dd>{{ state.transactions.length }}</dd>
            <dt>Écritures manuelles</dt><dd>{{ state.ecritures.length }}</dd>
            <dt>Écritures au journal</dt><dd>{{ journal.length }}</dd>
          </dl>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.methodes { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.methode { display: flex; gap: 12px; align-items: flex-start; text-align: left; padding: 14px 16px; border: 1px solid var(--line); border-radius: var(--radius-lg); background: var(--card); cursor: pointer; }
.methode:hover { border-color: var(--navy-600); }
.methode.active { border-color: var(--navy-700); box-shadow: 0 0 0 3px var(--navy-100); background: var(--navy-50); }
.methode .radio { width: 16px; height: 16px; border-radius: 50%; border: 2px solid var(--ink-4); flex-shrink: 0; margin-top: 2px; }
.methode.active .radio { border-color: var(--navy-800); box-shadow: inset 0 0 0 3px #fff; background: var(--navy-800); }
.tdfn { margin-top: 16px; padding: 16px; border-radius: var(--radius-lg); background: var(--bg-2); }
.taux-principal { font-size: 18px; height: 38px; font-weight: 600; }
.exemple { padding-top: 8px; font-variant-numeric: tabular-nums; }
.logo-box { height: 120px; border: 1px dashed var(--line); border-radius: var(--radius); display: flex; align-items: center; justify-content: center; cursor: pointer; padding: 10px; }
.logo-box:hover { border-color: var(--navy-700); }
.logo-box img { max-width: 100%; max-height: 100%; object-fit: contain; }
input[type="range"] { accent-color: var(--navy-800); }
</style>
