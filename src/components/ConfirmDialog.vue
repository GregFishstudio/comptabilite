<script setup>
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from 'vue'
import { ui } from '../store.js'
import Icon from './Icon.vue'

const c = computed(() => ui.confirmation)
const saisie = ref('')
const btnAnnuler = ref(null)
const champ = ref(null)

const motOk = computed(() => !c.value?.motCle || saisie.value.trim().toUpperCase() === c.value.motCle.toUpperCase())

const fermer = (reponse) => {
  const conf = ui.confirmation
  if (!conf) return
  if (reponse && !motOk.value) return
  ui.confirmation = null
  conf.resolve(reponse)
}

watch(c, async (v) => {
  saisie.value = ''
  if (!v) return
  await nextTick()
  // Focus sur « Annuler » (ou sur le champ à retaper) : jamais sur l'action dangereuse
  ;(v.motCle ? champ.value : btnAnnuler.value)?.focus()
})

const clavier = (e) => {
  if (!ui.confirmation) return
  if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); fermer(false) }
  // Entrée valide seulement les confirmations sans risque, ou après avoir retapé le mot
  if (e.key === 'Enter' && (!c.value.danger || c.value.motCle) && motOk.value && document.activeElement !== btnAnnuler.value) { e.preventDefault(); fermer(true) }
}
onMounted(() => window.addEventListener('keydown', clavier, true))
onUnmounted(() => window.removeEventListener('keydown', clavier, true))
</script>

<template>
  <Teleport to="body">

      <div v-if="c" class="modal-back conf-back" @mousedown.self="fermer(false)">
        <div class="modal conf" role="alertdialog" aria-modal="true">
          <div class="conf-corps">
            <div class="conf-icone" :class="{ danger: c.danger }">
              <Icon :name="c.danger ? 'trash' : 'check'" :size="20" />
            </div>
            <div class="conf-texte">
              <h2>{{ c.titre }}</h2>
              <p v-if="c.message" class="conf-message">{{ c.message }}</p>
              <ul v-if="c.details?.length" class="conf-details">
                <li v-for="d in c.details" :key="d">{{ d }}</li>
              </ul>
              <div v-if="c.motCle" class="field" style="margin-top:14px">
                <label class="label">Pour confirmer, tape <span class="mono strong">{{ c.motCle }}</span></label>
                <input ref="champ" v-model="saisie" type="text" autocomplete="off" spellcheck="false" />
              </div>
            </div>
          </div>
          <div class="modal-foot">
            <button ref="btnAnnuler" class="btn" @click="fermer(false)">Annuler</button>
            <button class="btn" :class="c.danger ? 'btn-supprimer' : 'btn-primary'" :disabled="!motOk" @click="fermer(true)">{{ c.bouton }}</button>
          </div>
        </div>
      </div>

  </Teleport>
</template>

<style scoped>
.conf-back { z-index: 3000; align-items: center; padding-top: 0; }
.conf { width: 480px; }
.conf-corps { display: flex; gap: 16px; padding: 22px 22px 18px; }
.conf-icone {
  width: 40px; height: 40px; border-radius: 12px; flex-shrink: 0;
  display: flex; align-items: center; justify-content: center;
  background: var(--navy-100); color: var(--navy-800);
}
.conf-icone.danger { background: var(--danger-bg); color: var(--danger); }
.conf-texte { flex: 1; min-width: 0; }
.conf-texte h2 { font-size: 16px; margin-bottom: 6px; }
.conf-message { color: var(--ink-2); line-height: 1.5; white-space: pre-line; }
.conf-details { margin: 10px 0 0; padding: 10px 12px 10px 28px; background: var(--bg-2); border-radius: var(--radius); color: var(--ink-2); line-height: 1.6; font-size: 12.5px; }
.btn-supprimer { background: var(--danger); border-color: var(--danger); color: #fff; }
.btn-supprimer:hover:not(:disabled) { background: #912018; border-color: #912018; }
</style>
