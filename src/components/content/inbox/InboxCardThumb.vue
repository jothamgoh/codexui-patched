<template>
  <div class="inbox-card-thumb-row">
    <button class="inbox-card-thumb" type="button" :aria-label="`Open ${title}: ${label}`" @click="emit('open')">
      <img v-if="!failed" :src="src" :alt="label" loading="lazy" decoding="async" @error="failed = true">
      <ImageOff v-else class="inbox-card-thumb-missing" aria-hidden="true" />
    </button>
  </div>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import { ImageOff } from '@lucide/vue'

/**
 * The picture under a review's inbox row, as Duet's task rows show a page they made: a small
 * fixed-size preview joined to the row's mark by a thin line. Its box is drawn before the
 * picture loads, so the list does not move when it arrives.
 */
const props = defineProps<{ src: string; label: string; title: string }>()
const emit = defineEmits<{ (event: 'open'): void }>()

const failed = ref(false)
watch(() => props.src, () => { failed.value = false })
</script>

<style scoped>
/* Not positioned, so the joining line below is placed against the whole row. */
.inbox-card-thumb-row {
  padding: 0 16px 14px 50px;
}

/* From under the row's mark down to the middle of the picture, as Duet draws it. */
.inbox-card-thumb-row::before {
  content: '';
  position: absolute;
  top: 38px;
  bottom: 62px;
  left: 25px;
  width: 21px;
  border-bottom: 1.5px solid var(--border-strong);
  border-left: 1.5px solid var(--border-strong);
  border-bottom-left-radius: 10px;
  pointer-events: none;
}

.inbox-card-thumb {
  position: relative;
  display: block;
  width: 152px;
  height: 96px;
  overflow: hidden;
  border-radius: 12px;
  background: var(--surface-card);
  box-shadow: inset 0 0 0 1px var(--border-soft);
  -webkit-tap-highlight-color: transparent;
}

.inbox-card-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: top center;
}

/* A hairline over the picture, so a white page still has an edge. */
.inbox-card-thumb::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  box-shadow: inset 0 0 0 1px var(--border-soft);
  pointer-events: none;
}

.inbox-card-thumb-missing {
  width: 22px;
  height: 22px;
  margin: 37px auto;
  color: var(--text-faint);
}

.inbox-card-thumb:active {
  opacity: 0.85;
}

.inbox-card-thumb:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
</style>
