<script setup>
import { computed } from 'vue'
import { state } from '../store.js'

const props = defineProps({
  modelValue: String,
  types: { type: Array, default: null },  // ['vente'] | ['achat', 'invest']
  disabled: Boolean,
  court: Boolean,
})
const emit = defineEmits(['update:modelValue'])

const codes = computed(() => state.codesTva.filter((c) =>
  (!props.types || props.types.includes(c.type)) && (c.actif !== false || c.id === props.modelValue)))
</script>

<template>
  <select :value="modelValue || ''" :disabled="disabled || !state.parametres.tva.assujetti" @change="emit('update:modelValue', $event.target.value)">
    <option value="">{{ court ? '—' : 'Sans TVA' }}</option>
    <option v-for="c in codes" :key="c.id" :value="c.id">{{ court ? `${c.taux}% ${c.id}` : `${c.id} — ${c.libelle} (${c.taux}%)` }}</option>
  </select>
</template>
