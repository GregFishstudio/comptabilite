<script setup>
import { ref, computed } from 'vue'
import { state, contactsIdx, creerContact } from '../store.js'
import { nomContact, adresseContact } from '../lib/format.js'
import Icon from './Icon.vue'

const props = defineProps({
  modelValue: String,
  type: { type: String, default: 'client' }, // client | fournisseur
  disabled: Boolean,
})
const emit = defineEmits(['update:modelValue'])

const recherche = ref('')
const ouvert = ref(false)
const actif = ref(0)

const choisi = computed(() => contactsIdx.value.get(props.modelValue))
const liste = computed(() => {
  const q = recherche.value.toLowerCase().trim()
  return state.contacts
    .filter((c) => c.type === props.type || c.type === 'les deux')
    .filter((c) => !q || [nomContact(c), c.prenom, c.nom, c.localite, c.numero, c.email].join(' ').toLowerCase().includes(q))
    .sort((a, b) => nomContact(a).localeCompare(nomContact(b)))
    .slice(0, 40)
})

const choisir = (c) => {
  emit('update:modelValue', c.id)
  recherche.value = ''
  ouvert.value = false
}
const creer = () => {
  const nom = recherche.value.trim()
  if (!nom) return
  choisir(creerContact({ type: props.type, societe: nom }))
}
const clavier = (e) => {
  if (e.key === 'ArrowDown') { actif.value = Math.min(actif.value + 1, liste.value.length - 1); e.preventDefault() }
  if (e.key === 'ArrowUp') { actif.value = Math.max(actif.value - 1, 0); e.preventDefault() }
  if (e.key === 'Enter') { if (liste.value[actif.value]) choisir(liste.value[actif.value]); else creer() }
  if (e.key === 'Escape') ouvert.value = false
}
const fermer = () => setTimeout(() => { ouvert.value = false }, 150)
</script>

<template>
  <div class="cp">
    <div v-if="choisi" class="cp-choisi">
      <div class="cp-info">
        <div class="strong ellipsis">{{ nomContact(choisi) }} <span class="muted small mono">{{ choisi.numero }}</span></div>
        <div class="muted small ellipsis">{{ adresseContact(choisi).slice(1).join(', ') || 'Adresse incomplète' }}</div>
      </div>
      <button v-if="!disabled" class="btn btn-ghost btn-icon" title="Changer" @click="emit('update:modelValue', null)"><Icon name="x" :size="14" /></button>
    </div>
    <template v-else>
      <input v-model="recherche" type="search" :placeholder="type === 'fournisseur' ? 'Rechercher un fournisseur…' : 'Rechercher un client…'"
        :disabled="disabled" @focus="ouvert = true; actif = 0" @blur="fermer" @keydown="clavier" @input="ouvert = true; actif = 0" />
      <div v-if="ouvert" class="cp-menu">
        <div v-for="(c, i) in liste" :key="c.id" class="cp-item" :class="{ actif: i === actif }" @mousedown.prevent="choisir(c)">
          <span class="ellipsis">{{ nomContact(c) }}</span>
          <span class="muted small">{{ c.localite }}</span>
        </div>
        <div v-if="recherche.trim()" class="cp-item cp-new" @mousedown.prevent="creer">
          <Icon name="plus" :size="13" /> Créer « {{ recherche.trim() }} »
        </div>
        <div v-if="!liste.length && !recherche.trim()" class="cp-item muted">Aucun contact</div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.cp { position: relative; }
.cp-choisi { display: flex; align-items: center; gap: 8px; border: 1px solid var(--line); border-radius: var(--radius); padding: 5px 4px 5px 10px; min-height: 30px; }
.cp-info { flex: 1; min-width: 0; line-height: 1.35; }
.cp-menu { position: absolute; top: calc(100% + 2px); left: 0; right: 0; z-index: 50; background: #fff; border: 1px solid var(--ink); border-radius: var(--radius); max-height: 280px; overflow-y: auto; box-shadow: 0 8px 24px rgba(0,0,0,.12); }
.cp-item { display: flex; justify-content: space-between; gap: 8px; padding: 6px 10px; cursor: pointer; }
.cp-item:hover, .cp-item.actif { background: var(--navy-50); }
.cp-new { border-top: 1px solid var(--line); color: var(--navy-700); font-weight: 600; justify-content: flex-start; align-items: center; gap: 6px; }
</style>
