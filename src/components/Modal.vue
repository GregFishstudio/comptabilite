<script setup>
import { onMounted, onUnmounted } from 'vue'
import Icon from './Icon.vue'

defineProps({ titre: String, taille: { type: String, default: '' } })
const emit = defineEmits(['fermer'])

const echap = (e) => { if (e.key === 'Escape') emit('fermer') }
onMounted(() => window.addEventListener('keydown', echap))
onUnmounted(() => window.removeEventListener('keydown', echap))
</script>

<template>
  <Teleport to="body">
    <div class="modal-back" @mousedown.self="emit('fermer')">
      <div class="modal" :class="taille ? 'modal-' + taille : ''">
        <div class="modal-head">
          <h2>{{ titre }}</h2>
          <button class="btn btn-ghost btn-icon" @click="emit('fermer')" title="Fermer"><Icon name="x" /></button>
        </div>
        <div class="modal-body"><slot /></div>
        <div class="modal-foot" v-if="$slots.pied"><slot name="pied" /></div>
      </div>
    </div>
  </Teleport>
</template>
