<script setup>
import { computed } from 'vue'
const props = defineProps({ statut: String })

const classe = computed(() => ({
  'Brouillon': 'brouillon', 'Envoyé': 'envoye', 'Accepté': 'accepte', 'Refusé': 'refuse', 'Facturé': 'facture',
  'Ouvert': 'ouvert', 'Partiel': 'partiel', 'Payé': 'paye', 'En retard': 'retard', 'Annulé': 'annule', 'Soldé': 'solde',
  'À rapprocher': 'ouverte', 'Rapprochée': 'rapprochee', 'Ignorée': 'ignoree',
}[props.statut] || ''))
</script>

<template>
  <span class="tag" :class="'tag-' + classe">{{ statut }}</span>
</template>
