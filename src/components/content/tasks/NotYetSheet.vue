<template>
  <BottomSheet :open="todo !== null" title="Not yet" @update:open="!$event && emit('close')">
    <div v-if="todo" class="not-yet" data-not-yet-sheet>
      <p class="not-yet-lead">{{ back ? `${back}. Change it, or bring it back now.` : 'Put it off until a time. It comes back by itself then, as it was.' }}</p>
      <div class="not-yet-choices" role="group" aria-label="Put it off until">
        <button v-for="choice in choices" :key="choice.label" type="button" class="not-yet-choice" :disabled="busy" data-not-yet-choice @click="void choose(choice.untilIso)">
          <span>{{ choice.label }}</span>
          <span class="not-yet-time">{{ when(choice.untilIso) }}</span>
        </button>
        <label class="not-yet-choice is-date">
          <span>Pick a date</span>
          <input type="date" class="not-yet-date" :min="today" :disabled="busy" aria-label="Pick a date: it comes back at 9:00 AM that day" data-not-yet-date @change="onDate">
        </label>
      </div>
      <button v-if="back" type="button" class="not-yet-back" :disabled="busy" data-not-yet-bring-back @click="void choose(null)">Bring it back now</button>
      <p v-if="error" class="not-yet-error" role="alert">{{ error }}</p>
    </div>
  </BottomSheet>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import BottomSheet from '@/components/ui/sheet/BottomSheet.vue'
import type { TodoItem } from '../../../api/chatTasks'
import { useTodos } from '../../../composables/useTodos'
import { dateInputValue } from '../../../utils/inboxTasks'
import { notYetChoices, notYetFromDate } from '../../../utils/inbox'
import { capitalized, formatWhen } from '../../../utils/relativeTime'
import { notYetBackLine, putOffUntil } from '../../../utils/taskStates'

/**
 * Not yet's option sheet, from a task's ⋯ (Duet's first row): In 1 hour, This evening, Tomorrow
 * morning, This weekend, Next week, or Pick a date (9:00 AM that day). The task waits in Later until
 * then and comes back by itself, as it was. Once put off, it says when it comes back, and offers to
 * bring it back now.
 */
const props = defineProps<{
  /** The task to put off; null while the sheet is closed. */
  todo: TodoItem | null
  /** The time now, in ms. */
  now: number
}>()

const emit = defineEmits<{ (event: 'close'): void }>()

const { updateTodo } = useTodos()
const busy = ref(false)
const error = ref('')

const choices = computed(() => notYetChoices(new Date(props.now)))
const today = computed(() => dateInputValue(new Date(props.now).toISOString()))
/** When it comes back, while it is put off. */
const back = computed(() => {
  const until = props.todo?.snoozedUntilIso
  return until && putOffUntil(until, props.now) !== null ? notYetBackLine(until, props.now) : ''
})

watch(() => props.todo?.id, () => { error.value = '' })

function when(iso: string): string {
  return capitalized(formatWhen(iso, props.now, { sayToday: true }))
}

async function choose(untilIso: string | null): Promise<void> {
  const todo = props.todo
  if (!todo || busy.value) return
  busy.value = true
  error.value = ''
  try {
    await updateTodo(todo.id, { snoozedUntilIso: untilIso })
    emit('close')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Couldn’t put it off. Try again.'
  } finally {
    busy.value = false
  }
}

function onDate(event: Event): void {
  const untilIso = notYetFromDate((event.target as HTMLInputElement).value)
  if (untilIso) void choose(untilIso)
}
</script>

<style scoped>
.not-yet {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-bottom: 8px;
}

.not-yet-lead {
  margin: 0;
  color: var(--text-secondary);
  font-size: 15px;
  line-height: 20px;
  text-align: center;
}

.not-yet-choices {
  display: flex;
  flex-direction: column;
  padding: 4px;
  border-radius: 18px;
  background: var(--surface-card);
}

html[data-theme='light'] .not-yet-choices {
  box-shadow: inset 0 0 0 1px var(--border-subtle);
}

.not-yet-choice {
  position: relative;
  display: flex;
  min-height: 48px;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 14px;
  border-radius: 14px;
  color: var(--text-primary);
  font-size: 16px;
  text-align: left;
  -webkit-tap-highlight-color: transparent;
}

.not-yet-choice:active:not(:disabled) {
  background: var(--surface-hover);
}

.not-yet-choice:disabled {
  opacity: 0.45;
}

.not-yet-time {
  color: var(--text-tertiary);
  font-size: 14px;
  font-variant-numeric: tabular-nums;
}

.not-yet-date {
  min-width: 0;
  max-width: 60%;
  border: 0;
  background: transparent;
  color: var(--text-tertiary);
  font: inherit;
  font-size: 14px;
  text-align: right;
}

.not-yet-back {
  min-height: 48px;
  border-radius: var(--radius-pill);
  background: var(--surface-inverse);
  color: var(--content-bg);
  font-size: 16px;
  font-weight: 600;
}

.not-yet-back:disabled {
  opacity: 0.5;
}

.not-yet-error {
  margin: 0;
  color: var(--status-danger);
  font-size: 14px;
  line-height: 20px;
  text-align: center;
}

.not-yet-choice:focus-visible,
.not-yet-back:focus-visible,
.not-yet-date:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@media (hover: hover) and (pointer: fine) {
  .not-yet-choice:hover:not(:disabled) {
    background: var(--surface-hover);
  }
}
</style>
