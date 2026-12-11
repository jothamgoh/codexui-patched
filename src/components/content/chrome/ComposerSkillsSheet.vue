<template>
  <BottomSheet :open="open" title="Skills" description="Skills you add go with your next message." @update:open="emit('update:open', $event)">
    <input
      v-if="skills.length > SEARCH_FROM"
      v-model="query"
      class="skills-sheet-search"
      type="search"
      inputmode="search"
      enterkeyhint="search"
      autocomplete="off"
      placeholder="Search skills"
      aria-label="Search skills"
    />
    <div v-if="filtered.length > 0" class="skills-sheet-rows">
      <button
        v-for="skill in filtered"
        :key="skill.path"
        type="button"
        class="skills-sheet-row"
        :class="{ 'is-selected': selectedPaths.includes(skill.path) }"
        :aria-pressed="selectedPaths.includes(skill.path)"
        @click="emit('toggle', skill)"
      >
        <span class="skills-sheet-copy">
          <span class="skills-sheet-name">{{ skillDisplayName(skill.name) }}</span>
          <span v-if="skill.description" class="skills-sheet-description">{{ skill.description }}</span>
        </span>
        <Check v-if="selectedPaths.includes(skill.path)" class="skills-sheet-check" aria-hidden="true" />
      </button>
    </div>
    <p v-else class="skills-sheet-empty">No skills match “{{ query }}”</p>
  </BottomSheet>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Check } from '@lucide/vue'
import BottomSheet from '@/components/ui/sheet/BottomSheet.vue'
import { skillDisplayName } from '../../../utils/phoneChrome'

type Skill = { name: string; description: string; path: string }

/** Lists of this length or longer get a search field. */
const SEARCH_FROM = 8

/** The phone composer's skill list, opened from "+": one line of description per skill, as in Claude Duet. */
const props = defineProps<{
  open: boolean
  skills: Skill[]
  selectedPaths: string[]
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  toggle: [skill: Skill]
}>()

const query = ref('')

const filtered = computed(() => {
  const needle = query.value.trim().toLocaleLowerCase()
  if (!needle) return props.skills
  return props.skills.filter((skill) =>
    skill.name.toLocaleLowerCase().includes(needle) || skill.description.toLocaleLowerCase().includes(needle))
})

watch(() => props.open, (open) => { if (open) query.value = '' })
</script>

<style scoped>
.skills-sheet-search {
  display: block;
  width: 100%;
  height: 44px;
  margin-bottom: 12px;
  padding: 0 14px;
  border: 0;
  border-radius: 14px;
  outline: none;
  background: var(--surface-card);
  color: var(--text-primary);
  font-size: 16px;
}

.skills-sheet-search::placeholder {
  color: var(--text-tertiary);
}

.skills-sheet-search:focus-visible {
  box-shadow: 0 0 0 2px var(--accent-soft);
}

.skills-sheet-rows {
  display: flex;
  flex-direction: column;
  gap: 2px;
  overflow: hidden;
  border-radius: 20px;
}

.skills-sheet-row {
  display: flex;
  width: 100%;
  min-height: 60px;
  align-items: center;
  gap: 12px;
  padding: 10px 16px;
  background: var(--surface-card);
  color: var(--text-primary);
  text-align: left;
}

.skills-sheet-row:active {
  background: var(--surface-hover);
}

.skills-sheet-row:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.skills-sheet-copy {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 2px;
}

.skills-sheet-name {
  overflow: hidden;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 15px;
  line-height: 21px;
  color: var(--accent);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.skills-sheet-name::before {
  content: '/';
}

.skills-sheet-description {
  overflow: hidden;
  font-size: 14px;
  line-height: 19px;
  color: var(--text-tertiary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.skills-sheet-check {
  width: 22px;
  height: 22px;
  flex: none;
  color: var(--accent);
}

.skills-sheet-empty {
  margin: 0;
  padding: 24px 8px;
  text-align: center;
  font-size: 14px;
  color: var(--text-tertiary);
}
</style>
