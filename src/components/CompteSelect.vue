<script setup>
import { computed } from 'vue'
import { state } from '../store.js'

const props = defineProps({
  modelValue: String,
  types: { type: Array, default: null },   // filtre : ['charge', 'actif', …]
  vide: { type: String, default: '' },     // libellé de l'option vide
  disabled: Boolean,
})
const emit = defineEmits(['update:modelValue'])

const GROUPES = [
  ['actif', 'Actifs'], ['passif', 'Passifs'], ['produit', 'Produits'], ['charge', 'Charges'],
]
const groupes = computed(() => GROUPES
  .filter(([t]) => !props.types || props.types.includes(t))
  .map(([t, nom]) => ({
    nom,
    comptes: state.comptes.filter((c) => c.type === t && (c.actif !== false || c.numero === props.modelValue))
      .sort((a, b) => a.numero.localeCompare(b.numero)),
  })))
</script>

<template>
  <select :value="modelValue" :disabled="disabled" @change="emit('update:modelValue', $event.target.value)">
    <option value="">{{ vide || '—' }}</option>
    <optgroup v-for="g in groupes" :key="g.nom" :label="g.nom">
      <option v-for="c in g.comptes" :key="c.numero" :value="c.numero">{{ c.numero }} {{ c.nom }}</option>
    </optgroup>
  </select>
</template>
