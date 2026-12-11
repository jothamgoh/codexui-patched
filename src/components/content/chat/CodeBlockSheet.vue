<script setup lang="ts">
import { ref, watch } from 'vue'
import { Check, Copy } from '@lucide/vue'
import BottomSheet from '@/components/ui/sheet/BottomSheet.vue'
import { copyText } from './clipboard'
import type { CodeBlockContent } from './codeBlocks'

const props = defineProps<{ block: CodeBlockContent | null }>()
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
<style>
/*
 * The headers codeBlocks.ts adds to rendered code blocks, in replies and in
 * work-log narration, so these rules are not scoped. They show on phones only.
 */
.conversation-root .md-code-header {
  display: none;
}

.conversation-root .md-code-block:first-child > pre {
  margin-top: 0;
}

.conversation-root .md-code-block:last-child > pre {
  margin-bottom: 0;
}

@media (max-width: 767px) {
  .conversation-root .md-code-block {
    margin: 0.85em 0;
    overflow: hidden;
    border-radius: 14px;
    background: var(--surface-code);
  }

  .conversation-root .md-code-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 4px 4px 0 14px;
    color: var(--text-tertiary);
    font-family: ui-monospace, 'SF Mono', Menlo, monospace;
    font-size: 0.8125rem;
    -webkit-user-select: none;
    user-select: none;
  }

  .conversation-root .md-code-actions {
    display: flex;
  }

  .conversation-root .md-code-action {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 40px;
    height: 40px;
    border-radius: 10px;
    color: var(--text-tertiary);
  }

  .conversation-root .md-code-action:active {
    background: var(--surface-hover);
  }

  .conversation-root .md-code-action svg {
    width: 17px;
    height: 17px;
  }

  /* Beats the dark theme's code background in style.css. */
  html body .conversation-root .md-code-block pre {
    margin: 0;
    padding: 4px 14px 14px;
    border: 0;
    border-radius: 0;
    background: transparent;
    color: var(--text-primary);
    font-size: 0.8125rem;
    line-height: 1.55;
  }

  html body .conversation-root .md-code-block pre code {
    padding: 0;
    border: 0;
    background: transparent;
    color: inherit;
    font-size: inherit;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
}
</style>
