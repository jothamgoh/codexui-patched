<script setup lang="ts">
import BottomSheet from '@/components/ui/sheet/BottomSheet.vue'

defineProps<{
  open: boolean
  title: string
  body: string
  confirmLabel: string
  /** Paints the confirm button red, for actions that remove something. */
  destructive?: boolean
}>()

const emit = defineEmits<{ 'update:open': [value: boolean]; confirm: [] }>()
</script>

<template>
  <BottomSheet :open="open" :title="title" :description="body" hide-header @update:open="emit('update:open', $event)">
    <div class="confirm-sheet" data-confirm-sheet>
      <p class="confirm-sheet-title" aria-hidden="true">{{ title }}</p>
      <p class="confirm-sheet-body" aria-hidden="true">{{ body }}</p>
      <div class="confirm-sheet-actions">
        <button type="button" class="confirm-sheet-button" @click="emit('update:open', false)">Cancel</button>
        <button
          type="button"
          class="confirm-sheet-button confirm-sheet-button--primary"
          :class="{ 'confirm-sheet-button--destructive': destructive }"
          @click="emit('confirm')"
        >
          {{ confirmLabel }}
        </button>
      </div>
    </div>
  </BottomSheet>
</template>

<style scoped>
.confirm-sheet {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 4px 4px;
}

.confirm-sheet-title {
  margin: 0;
  color: var(--text-primary);
  font-size: 1.125rem;
  font-weight: 600;
  line-height: 1.35;
}

.confirm-sheet-body {
  margin: 0;
  color: var(--text-tertiary);
  font-size: 0.9375rem;
  line-height: 1.45;
}

.confirm-sheet-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 16px;
}

.confirm-sheet-button {
  min-height: 44px;
  padding: 0 20px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-primary);
  font-size: 0.9375rem;
  font-weight: 500;
}

.confirm-sheet-button:active {
  background: var(--surface-hover);
}

.confirm-sheet-button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.confirm-sheet-button--primary {
  border-color: var(--surface-inverse);
  background: var(--surface-inverse);
  color: var(--content-bg);
}

.confirm-sheet-button--destructive {
  border-color: var(--status-danger);
  background: var(--status-danger);
  /* Light text on the dark red of light mode, dark text on the salmon of dark mode. */
  color: var(--content-bg);
}

@media (max-width: 767px) {
  .confirm-sheet-actions {
    display: grid;
    grid-template-columns: 1fr 1fr;
  }
}
</style>
