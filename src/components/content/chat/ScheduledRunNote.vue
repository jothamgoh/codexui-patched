<script setup lang="ts">
import { computed, ref } from 'vue'
import { CalendarCheck, ChevronRight, Repeat, TextAlignStart } from '@lucide/vue'
import { useTodos } from '../../../composables/useTodos'
import { todoLinkState } from '../../../utils/inboxTasks'
import { withTaskLinkStates } from './appLinks'
import { renderChatMarkdown } from './chatMarkdown'

/**
 * A message CodexUI sent this chat in the user's place, as one small marker where the chat's reply
 * starts: a task's repeat ("Repeats daily at 8:45 AM · run 3"), a channel's check-in ("Check-in ·
 * 8:00 AM"), or the brief a task's chat starts with ("Task brief · Explain how a heat pump works").
 * Tapping it shows what the chat was sent, its links working as a reply's do, and `linkLabel`
 * under it when given, such as "Open task".
 */
const props = withDefaults(defineProps<{
  kind: 'repeat' | 'checkIn' | 'brief'
  /** "Repeats daily at 8:45 AM", "Check-in", "Task brief". */
  label: string
  /** "run 3", "8:00 AM", the task's title. */
  detail: string
  /** What the chat was sent, as markdown; '' when the marker is all there was. */
  text: string
  /** The marker's tooltip, such as the check-in's day and time. */
  title?: string
  /** A link under what the chat was sent, which emits `link`. */
  linkLabel?: string
}>(), { title: undefined, linkLabel: '' })

const emit = defineEmits<{ link: [] }>()

const open = ref(false)
const { todos } = useTodos()
const html = computed(() => open.value && props.text
  ? withTaskLinkStates(renderChatMarkdown(props.text), (todoId) => todoLinkState(todos.value.find((todo) => todo.id === todoId)))
  : '')
</script>

<template>
  <div class="scheduled-run" :data-scheduled-run="kind">
    <button
      type="button"
      class="scheduled-run-head"
      :title="title"
      :aria-expanded="text ? open : undefined"
      :aria-label="`${label}, ${detail}.${text ? ` ${open ? 'Hide' : 'Show'} what the chat was sent.` : ''}`"
      :disabled="!text"
      @click="open = !open"
    >
      <Repeat v-if="kind === 'repeat'" class="scheduled-run-icon" aria-hidden="true" />
      <TextAlignStart v-else-if="kind === 'brief'" class="scheduled-run-icon" aria-hidden="true" />
      <CalendarCheck v-else class="scheduled-run-icon" aria-hidden="true" />
      <span class="scheduled-run-label">{{ label }}</span>
      <span class="scheduled-run-sep" aria-hidden="true">·</span>
      <span class="scheduled-run-detail">{{ detail }}</span>
    </button>
    <div v-if="html" class="scheduled-run-text" v-html="html" />
    <button v-if="html && linkLabel" type="button" class="scheduled-run-link" @click="emit('link')">
      <span>{{ linkLabel }}</span>
      <ChevronRight aria-hidden="true" />
    </button>
  </div>
</template>

<style scoped>
.scheduled-run {
  display: flex;
  width: 100%;
  max-width: var(--conversation-readable-width, 100%);
  min-width: 0;
  flex-direction: column;
  align-items: flex-start;
  align-self: flex-start;
  gap: 4px;
}

.scheduled-run-head {
  display: inline-flex;
  max-width: 100%;
  min-height: 36px;
  align-items: center;
  gap: 6px;
  margin: 0;
  padding: 0 4px;
  border: 0;
  background: none;
  color: var(--text-tertiary);
  font: inherit;
  font-size: 14px;
  line-height: 18px;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}

.scheduled-run-head:disabled {
  cursor: default;
}

.scheduled-run-icon {
  width: 15px;
  height: 15px;
  flex: none;
  stroke-width: 1.9;
}

.scheduled-run-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.scheduled-run-sep {
  flex: none;
  color: var(--text-faint);
}

.scheduled-run-detail {
  flex: none;
  white-space: nowrap;
}

/* A brief names its task, which may be long: the title gives way, not "Task brief". */
.scheduled-run[data-scheduled-run='brief'] .scheduled-run-label {
  flex: none;
}

.scheduled-run[data-scheduled-run='brief'] .scheduled-run-detail {
  min-width: 0;
  flex: 0 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
}

.scheduled-run-link {
  display: inline-flex;
  min-height: 36px;
  align-items: center;
  gap: 4px;
  padding: 0 4px;
  color: var(--text-secondary);
  font: inherit;
  font-size: 14px;
  font-weight: 500;
  -webkit-tap-highlight-color: transparent;
}

.scheduled-run-link svg {
  width: 15px;
  height: 15px;
}

.scheduled-run-link:focus-visible {
  border-radius: 8px;
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.scheduled-run-head:focus-visible {
  border-radius: 8px;
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@media (hover: hover) and (pointer: fine) {
  .scheduled-run-head:not(:disabled):hover {
    color: var(--text-secondary);
  }
}

/* What the chat was sent, as a quiet card under the marker, rendered as a reply is. */
.scheduled-run-text {
  max-width: min(100%, 600px);
  padding: 10px 14px;
  border-radius: 18px;
  background: var(--surface-card);
  box-shadow: inset 0 0 0 1px var(--border-subtle);
  color: var(--text-secondary);
  font-size: 14px;
  line-height: 1.45;
  overflow-wrap: anywhere;
  user-select: text;
}

.scheduled-run-text :deep(> :first-child) {
  margin-top: 0;
}

.scheduled-run-text :deep(> :last-child) {
  margin-bottom: 0;
}

.scheduled-run-text :deep(:is(p, ul, ol)) {
  margin: 0 0 0.6em;
}

.scheduled-run-text :deep(:is(ul, ol)) {
  padding-left: 1.3em;
}

.scheduled-run-text :deep(ul) {
  list-style: disc;
}

.scheduled-run-text :deep(ol) {
  list-style: decimal;
}

.scheduled-run-text :deep(li) {
  margin: 0.15em 0;
}

.scheduled-run-text :deep(li::marker) {
  color: var(--text-tertiary);
}

.scheduled-run-text :deep(code) {
  font-size: 0.92em;
}
</style>
