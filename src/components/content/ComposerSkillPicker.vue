<template>
  <div v-if="visible" ref="rootRef" class="skill-picker" :class="{ 'is-phone': isMobile }" :style="positionStyle">
    <div class="skill-picker-header">
      <input
        ref="searchInputRef"
        v-model="query"
        class="skill-picker-search"
        type="text"
        placeholder="Search skills..."
        @keydown.escape.prevent="$emit('close')"
        @keydown.enter.prevent="selectHighlighted"
        @keydown.arrow-down.prevent="moveHighlight(1)"
        @keydown.arrow-up.prevent="moveHighlight(-1)"
      />
    </div>
    <ul v-if="filtered.length > 0" class="skill-picker-list" role="listbox">
      <li v-for="(skill, idx) in filtered" :key="skill.path">
        <button
          class="skill-picker-item"
          :class="{ 'is-highlighted': idx === highlightIndex }"
          type="button"
          @click="$emit('select', skill)"
          @pointerenter="highlightIndex = idx"
        >
          <span class="skill-picker-name">{{ skill.name }}</span>
          <span v-if="skill.description" class="skill-picker-desc">{{ skill.description }}</span>
        </button>
      </li>
    </ul>
    <div v-else class="skill-picker-empty">No skills found</div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useMobile } from '../../composables/useMobile'

export type SkillOption = {
  name: string
  description: string
  path: string
}

const props = defineProps<{
  skills: SkillOption[]
  visible: boolean
  anchorBottom?: number
  anchorLeft?: number
  /** Text typed after "/" in the composer, used while the picker's own search is empty. */
  filter?: string
}>()

const emit = defineEmits<{
  select: [skill: SkillOption]
  close: []
}>()

const { isMobile } = useMobile()
const rootRef = ref<HTMLElement | null>(null)
const searchInputRef = ref<HTMLInputElement | null>(null)
const query = ref('')
const highlightIndex = ref(0)

const filtered = computed(() => {
  const q = (query.value || props.filter || '').toLowerCase().trim()
  if (!q) return props.skills
  return props.skills.filter(
    (s) => s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q),
  )
})

const positionStyle = computed(() => {
  const styles: Record<string, string> = {}
  if (props.anchorBottom != null) styles.bottom = `${props.anchorBottom}px`
  if (props.anchorLeft != null) styles.left = `${props.anchorLeft}px`
  return styles
})

function moveHighlight(delta: number): void {
  if (filtered.value.length === 0) return
  highlightIndex.value = (highlightIndex.value + delta + filtered.value.length) % filtered.value.length
}

function selectHighlighted(): void {
  const skill = filtered.value[highlightIndex.value]
  if (!skill) return
  emit('select', skill)
}

function shouldAutoFocusSearch(): boolean {
  if (typeof window === 'undefined') return false
  return window.matchMedia('(hover: hover) and (pointer: fine)').matches
}

watch(() => props.visible, (v) => {
  if (v) {
    query.value = ''
    highlightIndex.value = 0
    if (shouldAutoFocusSearch()) {
      nextTick(() => searchInputRef.value?.focus())
    }
  }
})

watch([query, () => props.filter], () => {
  highlightIndex.value = 0
})
</script>

<style scoped>
@reference "tailwindcss";

/* The "/" menu: a card above the composer, each skill as "/name" with a line of description. */
.skill-picker {
  @apply absolute z-40 w-80 max-sm:w-[calc(100vw-2rem)] max-h-72 flex flex-col overflow-hidden;
  border-radius: var(--radius-popover);
  background: var(--surface-card);
  box-shadow: var(--shadow-popover);
  color: var(--text-primary);
}

.skill-picker-header {
  @apply px-1.5 pt-1.5;
}

.skill-picker-search {
  @apply w-full border-0 px-2.5 py-1.5 text-base sm:text-sm outline-none transition;
  border-radius: 10px;
  background: var(--surface-muted);
  color: var(--text-primary);
}

.skill-picker-search::placeholder {
  color: var(--text-tertiary);
}

.skill-picker-search:focus {
  box-shadow: 0 0 0 2px var(--accent-soft);
}

.skill-picker-list {
  @apply m-0 list-none p-1.5 overflow-y-auto flex-1;
}

.skill-picker-item {
  @apply flex w-full flex-col items-start gap-0.5 border-0 bg-transparent px-2.5 py-2 text-left transition;
  border-radius: 10px;
}

.skill-picker-item:hover,
.skill-picker-item.is-highlighted {
  background: var(--surface-hover);
}

.skill-picker-name {
  @apply max-w-full truncate font-mono text-[13px] leading-5;
  color: var(--accent);
}

.skill-picker-name::before {
  content: '/';
}

.skill-picker-desc {
  @apply max-w-full text-xs leading-4 line-clamp-1;
  color: var(--text-tertiary);
}

.skill-picker-empty {
  @apply p-3 text-center text-sm;
  color: var(--text-tertiary);
}

/* Phones, after Claude Duet: a card above the composer, filtered by what follows the "/". */
.skill-picker.is-phone {
  right: 0;
  bottom: calc(100% + 8px);
  width: auto;
  max-height: min(20rem, 45dvh);
  border: 0;
  border-radius: 20px;
  background: var(--surface-card);
  box-shadow: 0 0 0 1px var(--border-subtle), var(--shadow-float);
}

.skill-picker.is-phone .skill-picker-header {
  display: none;
}

.skill-picker.is-phone .skill-picker-list {
  padding: 6px;
}

.skill-picker.is-phone .skill-picker-item {
  min-height: 56px;
  justify-content: center;
  gap: 2px;
  padding: 8px 12px;
  border-radius: 12px;
  background: transparent;
}

.skill-picker.is-phone .skill-picker-item:active {
  background: var(--surface-hover);
}

.skill-picker.is-phone .skill-picker-name {
  max-width: 100%;
  overflow: hidden;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 15px;
  font-weight: 400;
  color: var(--accent);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.skill-picker.is-phone .skill-picker-name::before {
  content: '/';
}

.skill-picker.is-phone .skill-picker-desc {
  max-width: 100%;
  font-size: 14px;
  color: var(--text-tertiary);
}
</style>
