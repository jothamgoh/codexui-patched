<template>
  <section class="mac-status" aria-labelledby="mac-status-title" data-mac-status>
    <h2 id="mac-status-title" class="mac-status-title">This Mac</h2>
    <button type="button" class="mac-status-row" :class="{ 'is-problem': problem }" @click="emit('open')">
      <span class="mac-status-icon" aria-hidden="true">
        <LaptopMinimal />
        <span class="mac-status-dot" />
      </span>
      <span class="mac-status-copy">
        <span class="mac-status-name">{{ hostName || 'This Mac' }}</span>
        <span class="mac-status-line">{{ line }}</span>
      </span>
      <span v-if="aside" class="mac-status-aside" :class="{ 'is-attention': Boolean(problem) || needsYou > 0 }">{{ aside }}</span>
      <ChevronRight class="mac-status-chevron" aria-hidden="true" />
    </button>
    <p class="mac-status-checked">
      <span>{{ checkedWords }}</span>
      <span aria-hidden="true"> · </span>
      <button type="button" class="mac-status-again" :disabled="checking" @click="emit('checkAgain')">{{ checking ? 'Checking…' : 'Check again' }}</button>
    </p>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { ChevronRight, LaptopMinimal } from '@lucide/vue'
import type { ProviderHealthProblem } from '../../utils/providerHealth'
import { clockWords } from '../../utils/scheduleParts'

/**
 * This Mac, as Claude Duet's Sessions list ends with its computers ("mac-mini · On · 2 need input",
 * "Checked at 11:01 am · Check again"): whether Codex and Claude can run chats here, how many chats
 * need Jo, and when that was checked. Amber with what is wrong while one can't; a tap opens the
 * Accounts card, where Jo signs in.
 */
const props = defineProps<{
  /** The computer's own name, "mac-mini"; '' until the server says. */
  hostName: string
  problems: ProviderHealthProblem[]
  /** Chats waiting on Jo's OK, answer or decision. */
  needsYou: number
  /** When the providers last answered, in ms; null before they have. */
  checkedAt: number | null
  checking: boolean
}>()

const emit = defineEmits<{ (event: 'open'): void; (event: 'checkAgain'): void }>()

const problem = computed(() => props.problems[0] ?? null)
const line = computed(() => (problem.value ? [problem.value.title, problem.value.detail].filter(Boolean).join(' · ') : 'On'))
const aside = computed(() => {
  if (problem.value) return 'Accounts'
  return props.needsYou > 0 ? `${props.needsYou.toString()} ${props.needsYou === 1 ? 'needs' : 'need'} you` : ''
})
const checkedWords = computed(() => {
  if (!props.checkedAt) return 'Not checked yet'
  const at = new Date(props.checkedAt)
  return `Checked at ${clockWords(at.getHours(), at.getMinutes())}`
})
</script>

<style scoped>
.mac-status {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.mac-status-title {
  margin: 0;
  padding: 0 10px;
  color: var(--text-tertiary);
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
}

.mac-status-row {
  display: flex;
  width: 100%;
  min-height: 56px;
  align-items: center;
  gap: 12px;
  padding: 8px 10px;
  border-radius: 12px;
  color: var(--text-primary);
  text-align: left;
}

.mac-status-row:hover {
  background: var(--sidebar-row-hover);
}

.mac-status-row:focus-visible,
.mac-status-again:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.mac-status-icon {
  position: relative;
  display: inline-flex;
  flex: none;
  color: var(--text-secondary);
}

.mac-status-icon :deep(svg) {
  width: 20px;
  height: 20px;
}

.mac-status-dot {
  position: absolute;
  right: -3px;
  bottom: -2px;
  width: 9px;
  height: 9px;
  border-radius: var(--radius-pill);
  background: var(--status-ready);
  box-shadow: 0 0 0 2px var(--sidebar-bg);
}

.mac-status-row.is-problem .mac-status-dot {
  background: var(--status-attention);
}

.mac-status-copy {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
}

.mac-status-name {
  font-size: 14px;
  line-height: 20px;
}

.mac-status-line {
  overflow: hidden;
  color: var(--text-tertiary);
  font-size: 12.5px;
  line-height: 17px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mac-status-row.is-problem .mac-status-line {
  color: var(--status-attention);
}

.mac-status-aside {
  flex: none;
  color: var(--text-secondary);
  font-size: 13px;
}

.mac-status-aside.is-attention {
  color: var(--status-attention);
}

.mac-status-chevron {
  width: 16px;
  height: 16px;
  flex: none;
  color: var(--text-tertiary);
}

.mac-status-checked {
  margin: 0;
  padding: 0 10px;
  color: var(--text-tertiary);
  font-size: 12.5px;
  line-height: 18px;
}

.mac-status-again {
  color: var(--status-working);
}

.mac-status-again:disabled {
  color: var(--text-tertiary);
}

/* The phone's Chats tab draws each section as a card, as Duet's Sessions list does. */
@media (max-width: 767px) {
  .mac-status-title {
    padding: 0 14px;
    font-size: 15px;
    font-weight: 400;
  }

  .mac-status-row {
    min-height: 72px;
    padding: 12px 18px;
    border-radius: var(--radius-card);
    background: var(--surface-card);
  }

  .mac-status-row:hover {
    background: var(--surface-card);
  }

  .mac-status-row:active {
    background: var(--surface-hover);
  }

  .mac-status-icon :deep(svg) {
    width: 24px;
    height: 24px;
  }

  .mac-status-dot {
    box-shadow: 0 0 0 2px var(--surface-card);
  }

  .mac-status-name {
    font-size: 17px;
    line-height: 23px;
  }

  .mac-status-line {
    font-size: 15px;
    line-height: 21px;
  }

  .mac-status-aside {
    font-size: 15px;
  }

  .mac-status-checked {
    padding: 0 14px;
    font-size: 14px;
    line-height: 20px;
  }
}
</style>
