<template>
  <div class="workspace-summary-panel" :class="{ 'is-sheet': sheet }">
    <header class="workspace-summary-header">
      <div>
        <strong v-if="!sheet">Summary</strong>
        <span v-if="repositoryName">{{ repositoryName }}</span>
      </div>
      <button
        type="button"
        class="workspace-summary-refresh"
        :disabled="isLoadingStatus"
        aria-label="Refresh environment"
        title="Refresh environment"
        @click="emit('refresh')"
      >
        <RefreshCw :class="{ 'is-spinning': isLoadingStatus }" aria-hidden="true" />
      </button>
    </header>

    <section class="workspace-summary-section" aria-labelledby="workspace-environment-heading">
      <h2 id="workspace-environment-heading">Environment</h2>

      <div v-if="isLoadingStatus && !status" class="workspace-summary-state" role="status">
        <LoaderCircle class="is-spinning" aria-hidden="true" />
        Loading repository…
      </div>
      <div v-else-if="statusError" class="workspace-summary-state is-error" role="alert">
        <CircleAlert aria-hidden="true" />
        <span>{{ statusError }}</span>
        <Button variant="outline" size="sm" @click="emit('refresh')">Retry</Button>
      </div>
      <template v-else-if="status">
        <div class="workspace-summary-rows">
          <button
            type="button"
            class="workspace-summary-row"
            :disabled="branchDisabled"
            @click="emit('branch')"
          >
            <span class="workspace-summary-row-icon"><GitBranch aria-hidden="true" /></span>
            <span class="workspace-summary-row-copy">
              <strong>{{ currentBranchLabel }}</strong>
              <span>{{ branchSubtext }}</span>
            </span>
            <ChevronRight aria-hidden="true" />
          </button>

          <button type="button" class="workspace-summary-row" @click="emit('review')">
            <span class="workspace-summary-row-icon"><FileDiff aria-hidden="true" /></span>
            <span class="workspace-summary-row-copy">
              <strong>Changes</strong>
              <span>{{ changesSubtext }}</span>
            </span>
            <span v-if="status.isDirty" class="workspace-summary-dot" aria-label="Uncommitted changes" />
            <ChevronRight aria-hidden="true" />
          </button>
        </div>

        <p v-if="status.counts.conflicted > 0" class="workspace-summary-conflict">
          <TriangleAlert aria-hidden="true" />
          {{ status.counts.conflicted }} conflicted
          {{ status.counts.conflicted === 1 ? 'file needs' : 'files need' }} attention.
        </p>
      </template>
    </section>
  </div>
</template>

<script setup lang="ts">
import { ChevronRight, CircleAlert, FileDiff, GitBranch, LoaderCircle, RefreshCw, TriangleAlert } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import type { GitWorkspaceStatus } from '../../types/codex'

/** A chat's workspace at a glance: its branch and uncommitted changes. In a popover, or a phone sheet. */
defineProps<{
  repositoryName: string
  status: GitWorkspaceStatus | null
  isLoadingStatus: boolean
  statusError: string
  currentBranchLabel: string
  branchSubtext: string
  changesSubtext: string
  branchDisabled: boolean
  /** Laid out as Claude Duet's sheet rows instead of a compact popover list. */
  sheet?: boolean
}>()

const emit = defineEmits<{
  refresh: []
  branch: []
  review: []
}>()
</script>

<style scoped>
@reference "tailwindcss";

.workspace-summary-header {
  @apply flex min-h-10 items-center justify-between gap-2 pl-2.5 pr-0.5;
}

.workspace-summary-header > div {
  @apply flex min-w-0 flex-col;
}

.workspace-summary-header strong {
  @apply text-sm font-semibold;
  color: var(--text-primary);
}

.workspace-summary-header span {
  @apply truncate text-xs;
  color: var(--text-tertiary);
}

.workspace-summary-refresh {
  @apply inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition;
  color: var(--text-tertiary);
}

.workspace-summary-refresh:hover:not(:disabled) {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.workspace-summary-refresh svg {
  @apply h-4 w-4;
}

.workspace-summary-section {
  @apply mt-1;
}

.workspace-summary-section h2 {
  @apply m-0 px-2.5 pb-1 pt-1.5 text-xs font-medium;
  color: var(--text-tertiary);
}

.workspace-summary-rows {
  @apply flex flex-col gap-0.5;
}

.workspace-summary-row {
  @apply flex min-h-12 w-full min-w-0 items-center gap-2.5 border-0 bg-transparent px-2 text-left outline-none transition;
  border-radius: 12px;
  color: var(--text-primary);
}

.workspace-summary-row:hover,
.workspace-summary-row:focus-visible {
  background: var(--surface-hover);
}

.workspace-summary-row:disabled {
  @apply cursor-not-allowed opacity-60;
}

.workspace-summary-row-icon {
  @apply flex h-8 w-8 shrink-0 items-center justify-center rounded-full;
  background: var(--surface-active);
  color: var(--text-secondary);
}

.workspace-summary-row-icon svg {
  @apply h-4 w-4;
}

.workspace-summary-row-copy {
  @apply flex min-w-0 flex-1 flex-col;
}

.workspace-summary-row-copy strong {
  @apply truncate text-[13px] font-medium;
}

.workspace-summary-row-copy span {
  @apply truncate text-xs;
  color: var(--text-tertiary);
}

.workspace-summary-row > svg {
  @apply h-4 w-4 shrink-0;
  color: var(--text-faint);
}

.workspace-summary-dot {
  @apply h-2 w-2 shrink-0 rounded-full;
  background: var(--status-unread);
}

.workspace-summary-state {
  @apply flex min-h-24 flex-col items-center justify-center gap-2 px-3 py-4 text-center text-xs;
  color: var(--text-tertiary);
}

.workspace-summary-state > svg {
  @apply h-4 w-4;
}

.workspace-summary-state.is-error span,
.workspace-summary-state.is-error > svg {
  color: var(--status-danger);
}

.workspace-summary-conflict {
  @apply m-1 flex items-start gap-1.5 rounded-xl px-2.5 py-2 text-xs leading-4;
  background: color-mix(in srgb, var(--status-danger) 10%, transparent);
  color: var(--status-danger);
}

.workspace-summary-conflict svg {
  @apply mt-0.5 h-3.5 w-3.5 shrink-0;
}

.is-spinning {
  animation: workspace-summary-panel-spin 0.8s linear infinite;
}

@keyframes workspace-summary-panel-spin {
  to { transform: rotate(360deg); }
}

/* Phones: Claude Duet's sheet rows, one rounded card. */
.is-sheet .workspace-summary-header {
  padding: 0 0 4px 4px;
}

.is-sheet .workspace-summary-header span {
  font-size: 14px;
}

.is-sheet .workspace-summary-refresh {
  width: 40px;
  height: 40px;
}

.is-sheet .workspace-summary-section h2 {
  padding: 8px 4px;
  font-size: 14px;
}

.is-sheet .workspace-summary-rows {
  gap: 2px;
  overflow: hidden;
  border-radius: 20px;
}

.is-sheet .workspace-summary-row {
  min-height: 64px;
  gap: 14px;
  padding: 0 16px 0 12px;
  border-radius: 0;
  background: var(--surface-card);
}

.is-sheet .workspace-summary-row:active {
  background: var(--surface-hover);
}

.is-sheet .workspace-summary-row-icon {
  width: 40px;
  height: 40px;
}

.is-sheet .workspace-summary-row-icon svg {
  width: 20px;
  height: 20px;
}

.is-sheet .workspace-summary-row-copy strong {
  font-size: 16px;
}

.is-sheet .workspace-summary-row-copy span {
  font-size: 14px;
}

@media (prefers-reduced-motion: reduce) {
  .is-spinning {
    animation-duration: 1.6s;
  }
}
</style>
