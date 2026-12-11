<template>
  <Teleport to="body">
    <div v-if="visible" class="sdm-overlay" @click.self="$emit('close')">
      <div class="sdm-panel">
        <div class="sdm-header">
          <div class="sdm-title-area">
            <img
              v-if="skill.avatarUrl"
              class="sdm-avatar"
              :src="skill.avatarUrl"
              :alt="skill.owner"
              loading="lazy"
            />
            <div class="sdm-title-col">
              <div class="sdm-title-row">
                <h3 class="sdm-title">{{ skill.displayName || skill.name }}</h3>
                <span v-if="skill.installed && !effectiveEnabled" class="sdm-badge-disabled">Disabled</span>
              </div>
              <span class="sdm-owner">{{ skill.owner }}</span>
            </div>
          </div>
          <button class="sdm-close" type="button" aria-label="Close" @click="$emit('close')">
            <IconTablerX class="sdm-close-icon" />
          </button>
        </div>

        <div class="sdm-body">
          <p v-if="skill.description" class="sdm-desc">{{ skill.description }}</p>

          <div v-if="isLoadingReadme" class="sdm-readme-loading">Loading skill contents...</div>
          <div v-else-if="readmeContent" class="sdm-readme" v-html="renderedReadme"></div>

          <a class="sdm-link" :href="skill.url" target="_blank" rel="noopener noreferrer">View on GitHub</a>
        </div>

        <div class="sdm-footer">
          <div class="sdm-footer-actions">
            <button
              v-if="skill.installed"
              class="sdm-btn sdm-btn-danger"
              type="button"
              :disabled="isActing"
              @click="onUninstall"
            >
              {{ props.isUninstalling ? 'Uninstalling...' : 'Uninstall' }}
            </button>
            <button
              v-else
              class="sdm-btn sdm-btn-primary"
              type="button"
              :disabled="isActing"
              @click="onInstall"
            >
              {{ props.isInstalling ? 'Installing...' : 'Install' }}
            </button>

            <button
              v-if="skill.installed"
              class="sdm-btn sdm-btn-secondary"
              type="button"
              :disabled="isActing"
              @click="onToggleEnabled"
            >
              {{ effectiveEnabled ? 'Disable' : 'Enable' }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import IconTablerX from '../icons/IconTablerX.vue'

export type HubSkill = {
  name: string
  owner: string
  description: string
  displayName?: string
  publishedAt?: number
  avatarUrl?: string
  url: string
  installed: boolean
  path?: string
  enabled?: boolean
}

const props = defineProps<{
  skill: HubSkill
  visible: boolean
  isInstalling?: boolean
  isUninstalling?: boolean
}>()

const emit = defineEmits<{
  close: []
  install: [skill: HubSkill]
  uninstall: [skill: HubSkill]
  'toggle-enabled': [skill: HubSkill, enabled: boolean]
}>()

const localEnabled = ref<boolean | null>(null)
const readmeContent = ref('')
const isLoadingReadme = ref(false)

const effectiveEnabled = computed(() => localEnabled.value ?? props.skill.enabled ?? true)
const isActing = computed(() => (props.isInstalling === true) || (props.isUninstalling === true))

const renderedReadme = computed(() => {
  const raw = readmeContent.value
  if (!raw) return ''
  const withoutFrontmatter = raw.replace(/^---[\s\S]*?---\s*/, '')
  return simpleMarkdown(withoutFrontmatter)
})

function simpleMarkdown(md: string): string {
  const escaped = md
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
  return escaped
    .replace(/^### (.+)$/gm, '<h4>$1</h4>')
    .replace(/^## (.+)$/gm, '<h3>$1</h3>')
    .replace(/^# (.+)$/gm, '<h2>$1</h2>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/^- (.+)$/gm, '<li>$1</li>')
    .replace(/(<li>.*<\/li>\n?)+/g, '<ul>$&</ul>')
    .replace(/\n{2,}/g, '<br/><br/>')
    .replace(/\n/g, '<br/>')
}

async function fetchReadme(): Promise<void> {
  if (!props.skill.owner || !props.skill.name) return
  isLoadingReadme.value = true
  readmeContent.value = ''
  try {
    const params = new URLSearchParams({ owner: props.skill.owner, name: props.skill.name })
    const resp = await fetch(`/codex-api/skills-hub/readme?${params}`)
    if (!resp.ok) return
    const data = (await resp.json()) as { content?: string }
    readmeContent.value = data.content ?? ''
  } catch {
    // silently fail
  } finally {
    isLoadingReadme.value = false
  }
}

watch(() => props.visible, (v) => {
  if (v) {
    localEnabled.value = null
    readmeContent.value = ''
    void fetchReadme()
  }
})

function onInstall(): void {
  emit('install', props.skill)
}

function onUninstall(): void {
  emit('uninstall', props.skill)
}

function onToggleEnabled(): void {
  const next = !effectiveEnabled.value
  localEnabled.value = next
  emit('toggle-enabled', props.skill, next)
}
</script>

<style scoped>
@reference "tailwindcss";

/* A Duet sheet: rises from the bottom on phones, a centred card on wide screens. */
.sdm-overlay {
  @apply fixed inset-0 z-50 flex items-end sm:items-center justify-center;
  background: var(--overlay);
}

.sdm-panel {
  @apply w-full max-w-lg max-h-[90vh] sm:max-h-[80vh] flex flex-col overflow-hidden;
  border-radius: var(--radius-sheet) var(--radius-sheet) 0 0;
  background: var(--surface-sheet);
  box-shadow: var(--shadow-float);
  color: var(--text-primary);
}

@media (min-width: 640px) {
  .sdm-panel {
    border-radius: var(--radius-card);
  }
}

.sdm-header {
  @apply flex items-start justify-between gap-3 p-5 pb-3 shrink-0;
}

.sdm-title-area {
  @apply flex items-center gap-3 min-w-0;
}

.sdm-avatar {
  @apply w-10 h-10 rounded-full shrink-0;
  background: var(--surface-active);
}

.sdm-title-col {
  @apply flex flex-col gap-0.5 min-w-0;
}

.sdm-title-row {
  @apply flex items-center gap-2 min-w-0;
}

.sdm-title {
  @apply text-lg font-semibold m-0 truncate;
  color: var(--text-primary);
}

.sdm-badge-disabled {
  @apply shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium leading-none;
  background: var(--surface-active);
  color: var(--text-tertiary);
}

.sdm-owner {
  @apply text-xs;
  color: var(--text-tertiary);
}

.sdm-close {
  @apply shrink-0 h-9 w-9 rounded-full border-0 bg-transparent flex items-center justify-center transition;
  color: var(--text-secondary);
}

.sdm-close:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.sdm-close-icon {
  @apply w-5 h-5;
}

.sdm-body {
  @apply px-5 pb-4 flex flex-col gap-3 overflow-y-auto flex-1 min-h-0;
}

.sdm-desc {
  @apply m-0 text-sm leading-relaxed;
  color: var(--text-secondary);
}

.sdm-readme-loading {
  @apply text-xs;
  color: var(--text-tertiary);
}

.sdm-readme {
  @apply rounded-2xl p-4 text-[13px] leading-relaxed;
  background: var(--surface-card);
  color: var(--text-secondary);
}

.sdm-readme :deep(h2) {
  @apply text-sm font-semibold mt-3 mb-1;
  color: var(--text-primary);
}

.sdm-readme :deep(h3) {
  @apply text-[13px] font-semibold mt-2 mb-1;
  color: var(--text-primary);
}

.sdm-readme :deep(h4) {
  @apply text-xs font-medium mt-2 mb-0.5;
  color: var(--text-secondary);
}

.sdm-readme :deep(code) {
  @apply rounded-md px-1 py-0.5 text-[11.5px] font-mono;
  background: var(--code-inline-bg);
  color: var(--text-primary);
}

.sdm-readme :deep(ul) {
  @apply m-0 pl-4 list-disc;
}

.sdm-readme :deep(li) {
  @apply mb-0.5;
}

.sdm-readme :deep(strong) {
  @apply font-semibold;
}

.sdm-link {
  @apply text-xs no-underline hover:underline shrink-0;
  color: var(--accent);
}

.sdm-footer {
  @apply px-5 pt-3 pb-5 shrink-0;
}

.sdm-footer-actions {
  @apply flex items-center gap-2;
}

.sdm-btn {
  @apply min-h-10 rounded-full px-4 py-2 text-sm font-medium transition border-0 disabled:opacity-50 disabled:cursor-not-allowed;
}

.sdm-btn-primary {
  background: var(--text-primary);
  color: var(--content-bg);
}

.sdm-btn-primary:hover:not(:disabled) {
  opacity: 0.88;
}

.sdm-btn-danger {
  background: color-mix(in srgb, var(--status-danger) 14%, transparent);
  color: var(--status-danger);
}

.sdm-btn-danger:hover:not(:disabled) {
  background: color-mix(in srgb, var(--status-danger) 22%, transparent);
}

.sdm-btn-secondary {
  background: var(--surface-card);
  box-shadow: 0 0 0 1px var(--border-soft);
  color: var(--text-primary);
}

.sdm-btn-secondary:hover:not(:disabled) {
  background: var(--surface-hover);
}
</style>
