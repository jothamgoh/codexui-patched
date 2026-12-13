<template>
  <button
    class="skill-card"
    type="button"
    :class="{ 'is-disabled': skill.installed && skill.enabled === false }"
    @click="$emit('select', skill)"
  >
    <div class="skill-card-top">
      <img
        v-if="skill.avatarUrl"
        class="skill-card-avatar"
        :src="skill.avatarUrl"
        :alt="skill.owner"
        loading="lazy"
        @error="onAvatarError"
      />
      <div class="skill-card-avatar-fallback" v-else>{{ skill.owner.charAt(0) }}</div>
      <div class="skill-card-info">
        <div class="skill-card-header">
          <span class="skill-card-name">{{ skill.displayName || skill.name }}</span>
          <span v-if="skill.installed && skill.enabled === false" class="skill-card-badge-disabled">Disabled</span>
          <span v-else-if="skill.installed" class="skill-card-badge">Installed</span>
        </div>
        <span class="skill-card-owner">{{ skill.owner }}</span>
      </div>
    </div>
    <p v-if="skill.description" class="skill-card-desc">{{ skill.description }}</p>
    <span v-if="publishedLabel" class="skill-card-date">{{ publishedLabel }}</span>
  </button>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { formatDay } from '../../utils/relativeTime'

const props = defineProps<{
  skill: {
    name: string
    owner: string
    description: string
    displayName?: string
    publishedAt?: number
    avatarUrl?: string
    url: string
    installed: boolean
    enabled?: boolean
  }
}>()

defineEmits<{ select: [skill: unknown] }>()

const publishedLabel = computed(() => {
  const ts = props.skill.publishedAt
  if (!ts) return ''
  const d = new Date(ts)
  const now = Date.now()
  const diff = now - ts
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)}m ago`
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)}h ago`
  if (diff < 2592000_000) return `${Math.floor(diff / 86400_000)}d ago`
  return formatDay(d, { nowMs: now })
})

function onAvatarError(e: Event): void {
  const img = e.target as HTMLImageElement
  img.style.display = 'none'
}
</script>

<style scoped>
@reference "tailwindcss";

.skill-card {
  @apply flex flex-col gap-1.5 rounded-[20px] p-3.5 text-left transition cursor-pointer;
  background: var(--surface-card);
  box-shadow: 0 0 0 1px var(--border-subtle);
}

.skill-card:hover {
  box-shadow: 0 0 0 1px var(--border-strong), var(--shadow-float);
}

.skill-card:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}

.skill-card.is-disabled {
  @apply opacity-50;
}

.skill-card-top {
  @apply flex items-start gap-2.5;
}

.skill-card-avatar {
  @apply w-8 h-8 rounded-full shrink-0;
  background: var(--surface-active);
}

.skill-card-avatar-fallback {
  @apply w-8 h-8 rounded-full shrink-0 flex items-center justify-center text-xs font-medium uppercase;
  background: var(--surface-active);
  color: var(--text-secondary);
}

.skill-card-info {
  @apply flex flex-col gap-0.5 min-w-0 flex-1;
}

.skill-card-header {
  @apply flex items-center gap-2;
}

.skill-card-name {
  @apply text-sm font-medium truncate;
  color: var(--text-primary);
}

.skill-card-badge,
.skill-card-badge-disabled {
  @apply shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium leading-none;
}

.skill-card-badge {
  background: color-mix(in srgb, var(--status-ready) 14%, transparent);
  color: var(--status-ready);
}

.skill-card-badge-disabled {
  background: var(--surface-active);
  color: var(--text-tertiary);
}

.skill-card-owner {
  @apply text-xs;
  color: var(--text-tertiary);
}

.skill-card-desc {
  @apply m-0 text-xs line-clamp-2;
  color: var(--text-secondary);
}

.skill-card-date {
  @apply text-[10px];
  color: var(--text-faint);
}
</style>
