<template>
  <div class="settings-section" data-proactive-condense>
    <p id="proactive-condense-title" class="settings-label">Condense long channel chats</p>
    <div class="settings-group" role="radiogroup" aria-labelledby="proactive-condense-title">
      <button
        v-for="choice in choices"
        :key="choice.tokens"
        type="button"
        role="radio"
        class="proactive-condense-choice"
        :aria-checked="choice.tokens === setPoint"
        :disabled="!ready || saving"
        @click="void choose(choice.tokens)"
      >
        <span class="proactive-condense-choice-title">{{ choice.label }}</span>
        <span v-if="choice.detail" class="proactive-condense-choice-detail">{{ choice.detail }}</span>
        <Check v-if="choice.tokens === setPoint" class="proactive-condense-check" aria-hidden="true" />
      </button>
    </div>
    <p class="settings-caption">
      Right after a reply, a channel's chat that has grown past this sums up the conversation so far and carries on from the summary.
      Each reply then reads less, so it's quicker and uses less of your Claude usage. Chats on a model with a smaller memory condense earlier, once they're 60% full.
    </p>
    <p v-if="error" class="settings-error" role="alert">{{ error }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { Check } from '@lucide/vue'
import { useProactiveSettings } from '../../../composables/useProactiveSettings'
import { CONDENSE_CHOICES, DEFAULT_PROACTIVE_SETTINGS, setPointWords } from '../../../types/proactive'
import './settings.css'

/**
 * Settings › Proactive work › Condense long channel chats: the set point, in tokens of context,
 * past which a channel's chat condenses right after a reply (chatCondenser.ts). One tap saves it;
 * a set point saved elsewhere, such as through the API, shows as its own checked row.
 */
type Choice = { tokens: number; label: string; detail: string }

const DETAILS: Record<number, string> = {
  100_000: 'Most often, quickest replies',
  [DEFAULT_PROACTIVE_SETTINGS.condenseAtTokens]: 'Recommended',
  500_000: 'Least often, keeps the most',
}

const { settings, loadError, save } = useProactiveSettings()
const saving = ref(false)
const saveError = ref('')

const ready = computed(() => settings.value !== null)
const setPoint = computed(() => settings.value?.condenseAtTokens ?? null)
const error = computed(() => saveError.value || loadError.value)

const tokenWords = (tokens: number): string => `${setPointWords(tokens)} tokens`

const choices = computed<Choice[]>(() => {
  const offered: Choice[] = CONDENSE_CHOICES.map((tokens) => ({ tokens, label: tokenWords(tokens), detail: DETAILS[tokens] ?? '' }))
  const saved = setPoint.value
  if (saved === null || offered.some((choice) => choice.tokens === saved)) return offered
  return [...offered, { tokens: saved, label: tokenWords(saved), detail: 'Set elsewhere' }].sort((a, b) => a.tokens - b.tokens)
})

async function choose(tokens: number): Promise<void> {
  if (tokens === setPoint.value) return
  saving.value = true
  saveError.value = ''
  try {
    await save({ condenseAtTokens: tokens })
  } catch (caught) {
    saveError.value = caught instanceof Error && caught.message ? caught.message : 'Couldn’t save the set point. Try again.'
  } finally {
    saving.value = false
  }
}
</script>

<style scoped>
.proactive-condense-choice {
  display: flex;
  width: 100%;
  min-height: 52px;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  background: var(--surface-card);
  color: var(--text-primary);
  text-align: left;
  -webkit-tap-highlight-color: transparent;
}

.proactive-condense-choice:active:not(:disabled) {
  background: var(--surface-hover);
}

.proactive-condense-choice:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.proactive-condense-choice:disabled {
  cursor: not-allowed;
}

.proactive-condense-choice-title {
  font-size: 16px;
  line-height: 22px;
  font-variant-numeric: tabular-nums;
}

.proactive-condense-choice-detail {
  margin-left: auto;
  color: var(--text-tertiary);
  font-size: 15px;
  line-height: 20px;
}

.proactive-condense-check {
  width: 20px;
  height: 20px;
  flex: none;
  margin-left: auto;
  color: var(--text-primary);
}

.proactive-condense-choice-detail + .proactive-condense-check {
  margin-left: 4px;
}
</style>
