<script setup lang="ts">
import { ref, watch } from 'vue'
import { Check, Copy } from '@lucide/vue'
import BottomSheet from '@/components/ui/sheet/BottomSheet.vue'
import { copyText } from './clipboard'

export type ExpandedCode = { language: string; code: string }

const props = defineProps<{ block: ExpandedCode | null }>()
const emit = defineEmits<{ close: [] }>()

const copied = ref(false)
let copiedTimer = 0
watch(() => props.block, () => { copied.value = false })

async function copy(): Promise<void> {
  if (!props.block) return
  await copyText(props.block.code)
  copied.value = true
  window.clearTimeout(copiedTimer)
  copiedTimer = window.setTimeout(() => { copied.value = false }, 1500)
}
</script>

<template>
  <BottomSheet
    :open="block !== null"
    :title="block?.language || 'Code'"
    max-height="96dvh"
    @update:open="(open) => { if (!open) emit('close') }"
  >
    <template #actions>
      <button type="button" class="code-sheet-copy" :aria-label="copied ? 'Copied' : 'Copy code'" @click="copy">
        <Check v-if="copied" aria-hidden="true" />
        <Copy v-else aria-hidden="true" />
      </button>
    </template>
    <pre class="code-sheet-code" data-code-sheet>{{ block?.code }}</pre>
  </BottomSheet>
</template>

<style scoped>
.code-sheet-copy {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  border-radius: var(--radius-pill);
  color: var(--text-secondary);
}

.code-sheet-copy:active {
  background: var(--surface-hover);
}

.code-sheet-copy :deep(svg) {
  width: 19px;
  height: 19px;
}

.code-sheet-code {
  min-height: 60dvh;
  margin: 0;
  padding: 14px;
  border-radius: 12px;
  background: var(--surface-code);
  color: var(--text-primary);
  font-family: ui-monospace, 'SF Mono', Menlo, monospace;
  font-size: 0.8125rem;
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

:global(html[data-theme='dark']) .code-sheet-code {
  background: var(--surface-card);
}
</style>
