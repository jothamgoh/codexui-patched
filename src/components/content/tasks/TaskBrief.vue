<template>
  <div class="task-brief">
    <!-- As Duet's page: the title and note read as text. Rename and the note's edit are in the ⋯. -->
    <div class="task-title" data-task-title>
      <h1 class="task-title-text">{{ todo.text }}</h1>
      <button
        v-if="editor.editing.value"
        type="button"
        class="task-edit-done"
        data-task-edit-done
        @pointerdown.prevent
        @click="editor.finish"
      >
        Done
      </button>
    </div>
    <div v-if="editor.editing.value || todo.note" class="task-note" :class="{ 'is-editing': editor.editing.value }">
      <DictationField
        v-if="editor.editing.value"
        ref="noteField"
        v-model="editor.note.value"
        multiline
        label="Description"
        rows="1"
        :placeholder="suggested ? 'Why it matters' : 'Add a note'"
        maxlength="1000"
        @blur="editor.save"
        @busy-change="onDictation"
      />
      <p v-else class="task-note-text">{{ todo.note }}</p>
    </div>
    <!-- Duet's order, a line each: when it was noticed, then its due date and repeat once set, then a chat Resources leave out. -->
    <div class="task-meta" data-task-meta>
      <span v-if="noticed">{{ createdWord }} {{ noticed }}</span>
      <!-- Once set, and never on a done task: a tap changes it, as the ⋯ does. -->
      <button
        v-if="due"
        type="button"
        class="task-meta-line"
        :class="{ 'is-overdue': due.overdue }"
        title="Change the due date"
        data-task-due
        @click="openTaskSheet('due', todo.id)"
      >
        {{ due.text }}
      </button>
      <button v-if="repeatLine" type="button" class="task-meta-line" title="Change the repeat" data-task-repeat @click="openTaskSheet('repeat', todo.id)">
        {{ repeatLine }}
      </button>
      <!-- Put off: when it comes back, a tap to change it or bring it back now, as its ⋯ does. -->
      <button v-if="notYetLine" type="button" class="task-meta-line" title="Change when it comes back" data-task-not-yet @click="openTaskSheet('notYet', todo.id)">
        {{ notYetLine }}
      </button>
      <span v-if="byChat" class="task-followed" data-task-by-chat>
        {{ byChat.words }}
        <button type="button" class="task-followed-chat" :title="`Open ${byChat.title}`" @click="emit('openThread', byChat.threadId)">{{ byChat.title }}</button>
      </span>
      <span v-if="followedBy" class="task-followed">
        Followed by
        <button type="button" class="task-followed-chat" :title="`Open ${followedBy.title}`" @click="emit('openThread', followedBy.threadId)">{{ followedBy.title }}</button>
      </span>
    </div>

    <!-- Jo's own to-do: its steps are his checklist, each item a box he ticks, with its date. -->
    <section v-if="checklist" class="task-section" aria-label="Your checklist" data-task-checklist>
      <h2 v-if="todo.steps.length > 0" class="task-section-title">
        Your checklist<span class="task-checklist-count" :class="{ 'is-all-done': allDone }" data-checklist-count> · <Check v-if="allDone" class="task-checklist-count-tick" aria-hidden="true" />{{ countWords }}</span>
      </h2>
      <ol v-if="todo.steps.length > 0" class="task-checklist">
        <li v-for="item in checklistItems" :key="item.key" class="task-checklist-item" :class="{ 'is-done': item.done, 'is-skipped': item.skipped }" data-checklist-item>
          <button
            type="button"
            role="checkbox"
            class="task-checklist-tick"
            :aria-checked="item.done"
            :aria-label="item.due ? `${item.text} (${item.due})` : item.text"
            :disabled="isSaving(todo.id)"
            @click="void tick(item)"
          >
            <span class="task-checklist-box" aria-hidden="true">
              <svg v-if="item.done" viewBox="0 0 20 20"><path d="M5.6 10.4l2.9 2.8 5.9-6.2" /></svg>
            </span>
            <span class="task-checklist-body">
              <span class="task-checklist-text">{{ item.text }}</span>
              <span v-if="item.due" class="task-checklist-due" :class="{ 'is-overdue': item.overdue }">{{ item.due }}</span>
            </span>
          </button>
        </li>
      </ol>
      <p v-if="checklistError" class="task-checklist-error" role="alert">{{ checklistError }}</p>
      <!-- "Add an item" reads as text until tapped; then a field with its mic, which stays for the next item. -->
      <form v-if="!todo.completedAtIso" class="task-checklist-add" @submit.prevent="addItem">
        <Plus class="task-checklist-add-icon" aria-hidden="true" />
        <DictationField
          v-if="addingItem"
          ref="itemField"
          v-model="newItem"
          label="Add an item to your checklist"
          placeholder="Add an item"
          enterkeyhint="done"
          autocomplete="off"
          maxlength="200"
          data-checklist-add
          @blur="onItemBlur"
          @busy-change="onItemDictation"
        />
        <button v-else type="button" class="task-checklist-add-start" data-checklist-add-start @click="void startAdding()">Add an item</button>
      </form>
    </section>

    <section v-else-if="shownSteps.length > 0" class="task-section" :aria-label="stepsTitle" data-task-steps :data-steps-phase="phase">
      <h2 class="task-section-title">{{ stepsTitle }}</h2>
      <ol class="task-steps">
        <li v-for="step in shownSteps" :key="step.key" class="task-step" :class="`is-${step.state}`">
          <span class="task-step-glyph" aria-hidden="true">
            <svg v-if="step.state === 'done'" viewBox="0 0 20 20" class="task-glyph-done"><circle cx="10" cy="10" r="8" /><path d="M6.4 10.3l2.4 2.3 4.8-4.9" /></svg>
            <svg v-else-if="step.state === 'working'" viewBox="0 0 20 20" class="task-glyph-working"><circle cx="10" cy="10" r="7.5" /></svg>
            <svg v-else-if="step.state === 'waiting'" viewBox="0 0 20 20" class="task-glyph-waiting"><circle cx="10" cy="10" r="7.5" /></svg>
            <svg v-else-if="step.state === 'current'" viewBox="0 0 20 20" class="task-glyph-current"><circle cx="10" cy="10" r="7.5" /></svg>
            <svg v-else-if="step.state === 'skipped'" viewBox="0 0 20 20" class="task-glyph-skipped"><circle cx="10" cy="10" r="7.5" /><path d="M6.8 10h6.4" /></svg>
            <svg v-else viewBox="0 0 20 20" class="task-glyph-todo"><circle cx="10" cy="10" r="7.5" /></svg>
          </span>
          <span class="task-step-body">
            <span class="task-step-text">{{ step.text }}<span v-if="step.state !== 'todo'" class="sr-only"> ({{ STEP_STATE_WORDS[step.state] }})</span></span>
            <!-- What came of it, then the day it landed, small and grey: "Built and checked · Mon 14 Dec". -->
            <span v-if="step.result || step.landedAtIso" class="task-step-result">{{ step.result }}<span v-if="step.landedAtIso" class="task-step-landed" data-step-landed><span v-if="step.result" aria-hidden="true"> · </span>{{ stepLandedLabel(step.landedAtIso, now) }}</span></span>
          </span>
        </li>
      </ol>
      <!-- A long project: its open milestones and the latest few done, then the rest on a tap. -->
      <button v-if="calm.hidden > 0" type="button" class="task-steps-more" :aria-expanded="allSteps" data-task-steps-more @click="allSteps = !allSteps">
        {{ allSteps ? 'Show fewer' : `Show all ${steps.length.toString()}` }}
      </button>
    </section>

    <div v-if="(checklist ? todo.steps.length > 0 : shownSteps.length > 0) && (decisions.length > 0 || resources.length > 0)" class="task-wave" aria-hidden="true" />

    <section v-if="decisions.length > 0" class="task-section" aria-label="Decisions and updates">
      <h2 class="task-section-title">Decisions and updates</h2>
      <ul class="task-updates">
        <li v-for="entry in decisions" :key="entry.key">
          <!-- Jo's own comment: "You", an accent dot, and a long press (or right-click) to delete it. -->
          <div
            v-if="entry.kind === 'comment'"
            class="task-update is-comment"
            :class="{ 'is-deleting': deletingComment === entry.index }"
            tabindex="0"
            :aria-label="`Your comment: ${entry.comment.text}. Long press to delete it.`"
            data-task-comment
            @touchstart.passive="pressStart(entry.index)"
            @touchend="pressEnd"
            @touchmove.passive="pressEnd"
            @touchcancel="pressEnd"
            @contextmenu.prevent="deletingComment = entry.index"
            @keydown.delete.prevent="deletingComment = entry.index"
          >
            <span class="task-update-glyph" aria-hidden="true"><span class="task-update-dot is-you" /></span>
            <span class="task-update-body">
              <span class="task-update-text">{{ entry.comment.text }}<span class="task-update-source"> · You</span></span>
              <span class="task-update-time">{{ updateTime(entry.comment.atIso) }}</span>
            </span>
            <span v-if="deletingComment === entry.index" class="task-comment-actions">
              <button type="button" class="task-comment-delete" data-task-comment-delete @click="void removeComment(entry.index)">Delete</button>
              <button type="button" class="task-comment-keep" @click="deletingComment = null">Keep</button>
            </span>
          </div>
          <component
            :is="entry.update.link ? linkTag(entry.update.link) : 'div'"
            v-else
            class="task-update"
            :class="{ 'is-link': entry.update.link }"
            v-bind="entry.update.link ? linkAttrs(entry.update.link) : {}"
            @click="entry.update.link && onLinkClick($event, entry.update.link)"
          >
            <span class="task-update-glyph" aria-hidden="true">
              <ArrowUpRight v-if="entry.update.link" />
              <span v-else class="task-update-dot" />
            </span>
            <span class="task-update-body">
              <span class="task-update-text">{{ entry.update.text }}<span v-if="entry.update.source" class="task-update-source"> · {{ entry.update.source }}</span></span>
              <span class="task-update-time">{{ entry.update.link && copiedKey === linkKey(entry.update.link) ? 'Path copied' : updateTime(entry.update.atIso) }}</span>
            </span>
          </component>
        </li>
      </ul>
      <p v-if="commentError" class="task-checklist-error" role="alert">{{ commentError }}</p>
    </section>

    <section v-if="resources.length > 0" class="task-section" aria-label="Resources">
      <h2 class="task-section-title">Resources</h2>
      <ul class="task-resources">
        <li v-for="resource in resources" :key="resource.key">
          <component
            :is="linkTag(resource.link)"
            class="task-resource"
            v-bind="linkAttrs(resource.link)"
            @click="onLinkClick($event, resource.link)"
          >
            <ChannelIcon v-if="resource.channel" :icon="resource.channel.icon" :color="resource.channel.color" tile />
            <span v-else class="task-resource-tile" aria-hidden="true">
              <MessageCircle v-if="resource.link.kind === 'chat'" />
              <FileText v-else-if="resource.link.kind === 'file'" />
              <Globe v-else />
            </span>
            <span class="task-resource-text">
              <span class="task-resource-title">{{ resource.title }}</span>
              <span v-if="resource.detail || copiedKey === linkKey(resource.link)" class="task-resource-detail">
                {{ copiedKey === linkKey(resource.link) ? 'Path copied' : resource.detail }}
              </span>
            </span>
          </component>
        </li>
      </ul>
    </section>
    <TaskMadeSection :todo="todo" :now="now" :chat="chat" @open-thread="emit('openThread', $event)" />
    <!-- What its chat was told, folded: the brief that started it, else the steps nobody ticked. -->
    <details v-if="asked || folded" class="task-asked" data-task-asked @toggle="askedOpen = ($event.target as HTMLDetailsElement).open">
      <summary class="task-asked-toggle">
        <ChevronRight class="task-asked-chevron" aria-hidden="true" />
        <span>What {{ chat?.agent ?? 'Claude' }} was asked</span>
      </summary>
      <template v-if="askedOpen">
        <div v-if="asked" class="task-asked-text" v-html="askedHtml" />
        <div v-else class="task-asked-text">
          <p>Suggested steps:</p>
          <ol>
            <li v-for="step in steps" :key="step.key">{{ step.text }}</li>
          </ol>
        </div>
      </template>
    </details>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { ArrowUpRight, Check, ChevronRight, FileText, Globe, MessageCircle, Plus } from '@lucide/vue'
import type { TodoComment, TodoItem, TodoLink, TodoUpdate } from '../../../api/chatTasks'
import type { Channel } from '../../../types/channels'
import { useTaskPage } from '../../../composables/useTaskPage'
import { useTodos } from '../../../composables/useTodos'
import { checklistProgress, isSuggestedTodo, stepsAreChecklist, taskCreatedWord, taskDueLine, taskTimeLabel, todoLinkState } from '../../../utils/inboxTasks'
import type { AgentName } from '../../../utils/chatProvider'
import { capitalized } from '../../../utils/relativeTime'
import type { InboxTone } from '../../../utils/notificationActivity'
import { notYetBackLine, putOffUntil, TASK_STATE_LABELS, type TaskState } from '../../../utils/taskStates'
import ChannelIcon from '../channels/ChannelIcon.vue'
import { withTaskLinkStates } from '../chat/appLinks'
import { renderChatMarkdown } from '../chat/chatMarkdown'
import type { ChatPlan } from '../chat/plan'
import DictationField from '../DictationField.vue'
import { createBriefEditor, type TaskEdit as BriefEdit } from './taskBriefEditor'
import { calmSteps, checklistCountWords, checklistItemViews, stepLandedLabel, stepsFolded, stepsHeading, stepsPhase, stepViews, type ChecklistItemView, type StepState } from './taskSteps'
import TaskMadeSection from './TaskMadeSection.vue'

export type TaskChatState = { label: string; state: TaskState; tone: InboxTone; update: string; agent: AgentName }
/** A resource as the page lists it; a channel's chat carries its channel's icon and colour for its tile. */
export type TaskResourceView = { key: string; title: string; detail: string; link: TodoLink; channel: Pick<Channel, 'icon' | 'color'> | null }
/** An edit to one task, named by id (taskBriefEditor.ts). */
export type TaskEdit = BriefEdit

const STEP_STATE_WORDS: Record<Exclude<StepState, 'todo'>, string> = {
  working: 'in progress',
  waiting: 'waiting for you',
  current: 'next',
  done: 'done',
  skipped: 'skipped',
}

/**
 * A task's brief, as Duet's task page lists it: the title and description, read as text (the ⋯'s
 * Rename renames it, and its note row makes the note a field: editNote, taskBriefEditor.ts), when
 * it was noticed, who follows it, and once set its due date and repeat (each a line that opens its
 * sheet, as the ⋯ does; never on a done task), its steps (taskSteps.ts:
 * suggested, then what Claude is doing and did, ticked as its chat goes; on Jo's own to-do, "Your
 * checklist", whose items he ticks and adds to, each with its date), a wavy line, the
 * decisions and updates behind it with Jo's own comments among them ("You", an accent dot, a long
 * press to delete), the chats, files and links it came from, what it made, and
 * folded last, what its chat was asked: the brief that started it (`asked`), else steps nobody
 * ticked on a task that is over (stepsFolded), which never read as "What Claude did". The task
 * page shows it for a task not started or worked on in another chat; a started task's conversation
 * shows it at its top (TaskDetails).
 */
const props = withDefaults(defineProps<{
  todo: TodoItem
  now: number
  /** A started to-do's chat. */
  chat?: TaskChatState | null
  /** The started chat's plan, when it published one. */
  plan?: ChatPlan | null
  resources?: TaskResourceView[]
  /** The chat that follows this started task and hears how it goes. */
  followedBy?: { threadId: string; title: string } | null
  /** The chat a task waits on or runs in, which its row doesn't name: "Queued by Everything". */
  byChat?: { words: string; threadId: string; title: string } | null
  /** How it repeats, once it does: "Repeats daily at 8:45 AM" (useTaskView). */
  repeatLine?: string
  /** The message that carried the brief into the task's chat, as markdown; '' when it isn't loaded. */
  asked?: string
}>(), { chat: null, plan: null, resources: () => [], followedBy: null, byChat: null, repeatLine: '', asked: '' })

const emit = defineEmits<{
  (event: 'save', edit: TaskEdit): void
  (event: 'openThread', threadId: string): void
  (event: 'copyPath', path: string): void
}>()

const editor = createBriefEditor({ todo: () => props.todo, save: (edit) => emit('save', edit) })
const { openTaskSheet } = useTaskPage()
const copiedKey = ref('')
const noteField = ref<InstanceType<typeof DictationField> | null>(null)
const noteBox = () => noteField.value?.field() as HTMLTextAreaElement | null | undefined
let copiedTimer: ReturnType<typeof setTimeout> | null = null

const started = computed(() => Boolean(props.todo.threadId))
const suggested = computed(() => isSuggestedTodo(props.todo))
const nowDate = computed(() => new Date(props.now))
const due = computed(() => taskDueLine(props.todo, nowDate.value))
/** "Not yet · Back Mon 21 Dec, 9:00 AM", while it is put off. */
const notYetLine = computed(() => {
  const until = props.todo.snoozedUntilIso
  return until && !props.todo.completedAtIso && putOffUntil(until, props.now) !== null ? `${TASK_STATE_LABELS.not_yet} · ${notYetBackLine(until, props.now)}` : ''
})
const noticed = computed(() => taskTimeLabel(props.todo.createdAtIso, nowDate.value))
const createdWord = computed(() => taskCreatedWord(props.todo))
const phase = computed(() => stepsPhase({ started: started.value, done: Boolean(props.todo.completedAtIso), state: props.chat?.state ?? null }))
const stepsTitle = computed(() => stepsHeading(phase.value, props.chat?.agent ?? 'Claude'))
const steps = computed(() => stepViews({ steps: props.todo.steps, plan: started.value ? props.plan : null, phase: phase.value, tone: props.chat?.tone ?? null }))
/** Steps nobody ticked on a task that is over: in "What Claude was asked", not a section of their own. */
const folded = computed(() => stepsFolded(phase.value, steps.value))
/** A long project's milestones: the open ones and the latest few done, until "Show all". */
const calm = computed(() => calmSteps(steps.value))
const allSteps = ref(false)
const shownSteps = computed(() => (folded.value ? [] : allSteps.value ? steps.value : calm.value.shown))
const askedOpen = ref(false)
const { todos, tickStep, isSaving, deleteComment } = useTodos()

/** A line under "Decisions and updates": a chat's update, or one of Jo's own comments, by its place among them. */
type DecisionEntry = { kind: 'update'; key: string; atIso: string; update: TodoUpdate } | { kind: 'comment'; key: string; atIso: string; comment: TodoComment; index: number }
/** The chats' updates and Jo's comments, in the order they were made. */
const decisions = computed<DecisionEntry[]>(() => [
  ...props.todo.updates.map((update, index): DecisionEntry => ({ kind: 'update', key: `update:${index.toString()}`, atIso: update.atIso, update })),
  ...(props.todo.comments ?? []).map((comment, index): DecisionEntry => ({ kind: 'comment', key: `comment:${index.toString()}:${comment.atIso}`, atIso: comment.atIso, comment, index })),
].sort((left, right) => (Date.parse(left.atIso) || 0) - (Date.parse(right.atIso) || 0)))

/** The comment a long press offers to delete. */
const deletingComment = ref<number | null>(null)
const commentError = ref('')
let pressTimer: ReturnType<typeof setTimeout> | null = null

function pressStart(index: number): void {
  pressEnd()
  pressTimer = setTimeout(() => {
    pressTimer = null
    deletingComment.value = index
  }, 500)
}

function pressEnd(): void {
  if (pressTimer) clearTimeout(pressTimer)
  pressTimer = null
}

async function removeComment(index: number): Promise<void> {
  deletingComment.value = null
  commentError.value = ''
  try {
    await deleteComment(props.todo.id, index)
  } catch (cause) {
    commentError.value = cause instanceof Error ? cause.message : 'Couldn’t delete the comment. Try again.'
  }
}

/** Jo's own to-do: its steps are his checklist (stepsAreChecklist), which he ticks here. */
const checklist = computed(() => stepsAreChecklist(props.todo))
const checklistItems = computed(() => checklistItemViews(props.todo.steps, nowDate.value))
const progress = computed(() => checklistProgress(props.todo.steps))
const allDone = computed(() => props.todo.steps.length > 0 && !progress.value.next)
const countWords = computed(() => checklistCountWords(progress.value))
const checklistError = ref('')
const newItem = ref('')
const addingItem = ref(false)
const addingByVoice = ref(false)
const itemField = ref<InstanceType<typeof DictationField> | null>(null)

/** Ticks an item, or unticks it; the last one ticked leaves the to-do open, for Jo to close. */
async function tick(item: ChecklistItemView): Promise<void> {
  checklistError.value = ''
  try {
    await tickStep(props.todo.id, item.index, !item.done)
  } catch (cause) {
    checklistError.value = cause instanceof Error ? cause.message : 'Couldn’t tick it off. Try again.'
  }
}

/** "Add an item": the line becomes a field with its mic, focused. */
async function startAdding(): Promise<void> {
  addingItem.value = true
  await nextTick()
  itemField.value?.field()?.focus()
}

/** Adds the typed or dictated item at the end of the checklist, still to do and undated. */
function addItem(): void {
  const text = newItem.value.replace(/\s+/gu, ' ').trim()
  if (!text || addingByVoice.value) return
  emit('save', { todoId: props.todo.id, patch: { steps: [...props.todo.steps.map((step) => ({ text: step.text })), { text }] } })
  newItem.value = ''
}

/** Leaving the field adds what it holds, then it reads as text again, unless the mic is still listening. */
function onItemBlur(): void {
  if (addingByVoice.value) return
  addItem()
  addingItem.value = false
}

/** Words dictated with the field unfocused never blur it, so they're added when the mic is done. */
function onItemDictation(busy: boolean): void {
  addingByVoice.value = busy
  if (!busy && newItem.value.trim()) addItem()
}
const askedHtml = computed(() => (askedOpen.value && props.asked
  ? withTaskLinkStates(renderChatMarkdown(props.asked), (todoId) => todoLinkState(todos.value.find((todo) => todo.id === todoId)))
  : ''))

function fit(field: HTMLTextAreaElement | null | undefined): void {
  if (!field) return
  field.style.height = 'auto'
  field.style.height = `${field.scrollHeight.toString()}px`
}

/** Reads the task afresh, as when the page opens on it: text, not fields. */
async function reset(): Promise<void> {
  editor.reset()
  copiedKey.value = ''
  askedOpen.value = false
  allSteps.value = false
  checklistError.value = ''
  newItem.value = ''
  addingItem.value = false
  deletingComment.value = null
  commentError.value = ''
}

watch(() => props.todo.id, () => void reset(), { immediate: true })

/** The ⋯'s "Edit note" (or "Add a note"): the note becomes a field with its mic, the caret at its end, until Done. */
async function editNote(): Promise<void> {
  editor.edit()
  await nextTick()
  const box = noteBox()
  if (!box) return
  fit(box)
  box.scrollIntoView({ block: 'center' })
  box.focus({ preventScroll: true })
  box.setSelectionRange(box.value.length, box.value.length)
}

// A chat or another device may change the note while it shows; taken unless it is being typed in.
watch(() => props.todo.note, () => editor.take(document.activeElement === noteBox()))
// The field grows with its text, typed, dictated or changed elsewhere.
watch(editor.note, () => void nextTick(() => fit(noteBox())))

/** Words dictated with the field unfocused never blur it, so they save when the mic is done. */
function onDictation(busy: boolean): void {
  if (!busy) editor.save()
}

/** The note saves when it loses focus, on Done, and when the page closes. */
function saveText(): void {
  editor.save()
}

function linkKey(link: TodoLink): string {
  return `${link.kind}:${link.target}`
}

/** Web pages open in a new tab as links do; chats open here; a file's path is copied. */
function linkTag(link: TodoLink): string {
  return link.kind === 'url' ? 'a' : 'button'
}

function linkAttrs(link: TodoLink): Record<string, string> {
  if (link.kind === 'url') return { href: link.target, target: '_blank', rel: 'noreferrer noopener' }
  return { type: 'button', title: link.kind === 'file' ? `Copy ${link.target}` : 'Open the chat' }
}

function onLinkClick(event: MouseEvent, link: TodoLink): void {
  if (link.kind === 'url') return
  event.preventDefault()
  if (link.kind === 'chat') {
    emit('openThread', link.target)
    return
  }
  emit('copyPath', link.target)
  copiedKey.value = linkKey(link)
  if (copiedTimer) clearTimeout(copiedTimer)
  copiedTimer = setTimeout(() => { copiedKey.value = '' }, 1800)
}

/** An update's time on its own line: "Yesterday 2:27 PM". */
function updateTime(iso: string): string {
  return capitalized(taskTimeLabel(iso, nowDate.value))
}

onBeforeUnmount(() => {
  if (copiedTimer) clearTimeout(copiedTimer)
  pressEnd()
})

defineExpose({ saveText, reset, editNote })
</script>

<style scoped>
.task-brief {
  display: flex;
  flex-direction: column;
}

/* The title at Duet's size and weight, measured on its screenshots: 20 px, medium, 28 px a line. Done shows by it while the note is edited. */
.task-title {
  display: flex;
  align-items: flex-start;
  gap: 6px;
}

.task-title-text {
  min-width: 0;
  flex: 1;
  margin: 0;
  padding: 4px 0;
  color: var(--text-primary);
  font-size: 20px;
  font-weight: 500;
  line-height: 28px;
  letter-spacing: -0.01em;
  overflow-wrap: anywhere;
  user-select: text;
}

.task-edit-done {
  display: inline-flex;
  min-height: 34px;
  flex: none;
  align-items: center;
  margin-top: 1px;
  padding: 0 14px;
  border-radius: var(--radius-pill);
  background: var(--surface-inverse);
  color: var(--content-bg);
  font-size: 14px;
  font-weight: 600;
  -webkit-tap-highlight-color: transparent;
}

.task-note-text {
  margin: 0;
  padding: 6px 0 2px;
  color: var(--text-primary);
  font-size: 16px;
  line-height: 1.42;
  white-space: pre-line;
  overflow-wrap: anywhere;
  user-select: text;
}

.task-edit-done:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

/* Edit: the note becomes a field in place, with CodexUI's mic at its right. */
.task-note :deep([data-dictation-target]) {
  width: 100%;
  min-width: 0;
  min-height: 0;
  padding: 0 48px 0 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  box-shadow: none;
  color: var(--text-primary);
  resize: none;
  overflow: hidden;
}

.task-note {
  margin-top: 4px;
}

.task-note :deep([data-dictation-target]) {
  min-height: 44px;
  padding-top: 10px;
  padding-bottom: 10px;
  font-size: 16px;
  line-height: 1.42;
}

.task-note:first-child {
  margin-top: 0;
}

.task-note :deep([data-dictation-target]::placeholder) {
  color: var(--text-faint);
}

.task-note :deep([data-dictation-target]:focus-visible) {
  outline: none;
  box-shadow: 0 2px 0 var(--border-strong);
}

.task-note :deep(.dictation-field-mic) {
  top: 0;
  right: -6px;
  width: 44px;
  height: 44px;
  border-radius: var(--radius-pill);
  color: var(--text-tertiary);
}

.task-note :deep(.dictation-field-mic svg) {
  width: 20px;
  height: 20px;
}

/* A line each, as Duet's "Noticed 8:24 AM" sits on its own under the note. */
.task-meta {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  margin-top: 4px;
  color: var(--text-tertiary);
  font-size: 14px;
  line-height: 20px;
}

.task-meta:empty {
  display: none;
}

.task-followed {
  display: inline-flex;
  min-width: 0;
  max-width: 100%;
  align-items: baseline;
  gap: 4px;
}

/* The chat's name, in the link colour; a 44 px tall target around one line. */
.task-followed-chat {
  min-width: 0;
  min-height: 44px;
  margin: -12px 0;
  padding: 12px 0;
  overflow: hidden;
  border: 0;
  background: none;
  color: var(--status-working);
  font: inherit;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}

.task-followed-chat:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -8px;
  border-radius: 6px;
}

@media (hover: hover) and (pointer: fine) {
  .task-followed-chat:hover {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
}

/* The due date and repeat: text, as "Noticed" is, each a 44 px tall target around its line. */
.task-meta-line {
  position: relative;
  max-width: 100%;
  margin: 0;
  padding: 0;
  overflow: hidden;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}

.task-meta-line::before {
  content: '';
  position: absolute;
  inset: -12px 0;
}

.task-meta-line.is-overdue {
  color: var(--status-attention);
}

/* Duet's rhythm, measured on its screenshots: about 33 px from the line above a heading to its capitals, 21 px from a heading to its first row. */
.task-section {
  margin-top: 24px;
}

.task-section-title {
  margin: 0 0 10px;
  color: var(--text-primary);
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
}

.task-steps,
.task-updates,
.task-resources {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

.task-steps {
  gap: 8px;
}

/* Duet's indent: the text starts 48 px in, after a 20 px glyph. */
.task-step {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  color: var(--text-secondary);
  font-size: 16px;
  line-height: 1.38;
}

.task-step-glyph {
  display: inline-flex;
  width: 20px;
  height: 22px;
  flex: none;
  align-items: center;
  justify-content: center;
}

.task-step-glyph svg {
  width: 18px;
  height: 18px;
  fill: none;
  stroke-width: 1.6;
}

.task-glyph-todo {
  stroke: var(--text-faint);
  stroke-dasharray: 2.9 2.99;
}

.task-glyph-working {
  stroke: var(--status-working);
  stroke-width: 2;
  stroke-linecap: round;
  stroke-dasharray: 30 47.1;
  transform-origin: 50% 50%;
  animation: task-spin 1.1s linear infinite;
}

.task-glyph-waiting {
  stroke: var(--status-attention);
  stroke-width: 2;
}

.task-glyph-current {
  stroke: var(--text-secondary);
  stroke-width: 2;
}

/* Duet's done step: a grey filled circle with the tick cut out in the page's colour. */
.task-glyph-done circle {
  fill: var(--text-tertiary);
  stroke: none;
}

.task-glyph-done path {
  stroke: var(--task-page-bg, var(--content-bg));
  stroke-width: 1.9;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.task-glyph-skipped circle,
.task-glyph-skipped path {
  stroke: var(--text-faint);
  stroke-linecap: round;
}

@keyframes task-spin {
  to {
    transform: rotate(360deg);
  }
}

.task-step.is-working,
.task-step.is-waiting,
.task-step.is-current {
  color: var(--text-primary);
  font-weight: 600;
}

.task-step.is-done {
  color: var(--text-secondary);
}

.task-step.is-skipped {
  color: var(--text-tertiary);
}

.task-step-body {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}

/* What came of a done step, as Duet's grey line under it. */
.task-step-result {
  color: var(--text-tertiary);
  font-size: 14px;
  font-weight: 400;
  line-height: 1.38;
  overflow-wrap: anywhere;
}

/* The day it landed, after its result and smaller, kept on one line. */
.task-step-landed {
  color: var(--text-tertiary);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

/* "Show all 24": a quiet line under the steps, its words in line with theirs. */
.task-steps-more {
  display: inline-flex;
  min-height: 44px;
  align-items: center;
  margin: 2px 0 -10px 32px;
  color: var(--text-secondary);
  font-size: 15px;
  font-weight: 500;
  -webkit-tap-highlight-color: transparent;
}

.task-steps-more:focus-visible {
  border-radius: 8px;
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@media (hover: hover) and (pointer: fine) {
  .task-steps-more:hover {
    color: var(--text-primary);
  }
}

/* Jo's checklist: a rounded box he ticks, as his to-do's row has, then the item and its date. */
.task-checklist-count {
  color: var(--text-tertiary);
  font-weight: 500;
}

.task-checklist-count.is-all-done {
  color: var(--status-ready);
  font-weight: 600;
}

.task-checklist-count-tick {
  display: inline-block;
  width: 15px;
  height: 15px;
  margin: 0 3px -2px 0;
  stroke-width: 2.6;
}

.task-checklist {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

/* The whole line is the tap target, at least 44 px tall. */
.task-checklist-tick {
  display: flex;
  width: 100%;
  min-height: 44px;
  align-items: flex-start;
  gap: 12px;
  margin: 0 -8px;
  padding: 8px;
  border-radius: 14px;
  color: var(--text-primary);
  text-align: left;
  -webkit-tap-highlight-color: transparent;
  box-sizing: content-box;
}

.task-checklist-tick:active {
  background: var(--surface-hover);
}

.task-checklist-tick:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.task-checklist-box {
  display: inline-flex;
  width: 22px;
  height: 22px;
  flex: none;
  align-items: center;
  justify-content: center;
  margin-top: 0.5px;
  border-radius: 7px;
  box-shadow: inset 0 0 0 2px var(--text-faint);
  transition: background-color 140ms ease, box-shadow 140ms ease;
}

.task-checklist-box svg {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: var(--task-page-bg, var(--content-bg));
  stroke-width: 2.4;
  stroke-linecap: round;
  stroke-linejoin: round;
}

/* Ticked: a quiet grey box with its tick cut out, as Duet's done steps are; never a bright fill. */
.task-checklist-item.is-done .task-checklist-box {
  background: var(--text-tertiary);
  box-shadow: none;
}

.task-checklist-body {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 1px;
}

.task-checklist-text {
  font-size: 16px;
  line-height: 1.38;
  overflow-wrap: anywhere;
}

.task-checklist-due {
  color: var(--text-tertiary);
  font-size: 14px;
  line-height: 1.38;
}

.task-checklist-due.is-overdue {
  color: var(--status-attention);
}

.task-checklist-item.is-done .task-checklist-text,
.task-checklist-item.is-skipped .task-checklist-text {
  color: var(--text-tertiary);
}

.task-checklist-error {
  margin: 6px 0 0;
  color: var(--status-danger);
  font-size: 14px;
  line-height: 20px;
}

/* "Add an item": a quiet line under the list, with its mic. */
.task-checklist-add {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 2px;
}

.task-checklist-add-icon {
  width: 22px;
  height: 22px;
  flex: none;
  color: var(--text-tertiary);
}

.task-checklist-add-start {
  display: inline-flex;
  min-height: 44px;
  flex: 1;
  align-items: center;
  color: var(--text-tertiary);
  font-size: 16px;
  text-align: left;
  -webkit-tap-highlight-color: transparent;
}

.task-checklist-add-start:focus-visible {
  border-radius: 8px;
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@media (hover: hover) and (pointer: fine) {
  .task-checklist-add-start:hover {
    color: var(--text-secondary);
  }
}

.task-checklist-add :deep(.dictation-field) {
  min-width: 0;
  flex: 1;
}

.task-checklist-add :deep([data-dictation-target]) {
  width: 100%;
  min-height: 44px;
  padding: 0 48px 0 0;
  border: 0;
  background: transparent;
  box-shadow: none;
  color: var(--text-primary);
  font-size: 16px;
}

.task-checklist-add :deep([data-dictation-target]::placeholder) {
  color: var(--text-tertiary);
}

.task-checklist-add :deep([data-dictation-target]:focus-visible) {
  outline: none;
  box-shadow: 0 2px 0 var(--border-strong);
}

.task-checklist-add :deep(.dictation-field-mic) {
  top: 0;
  right: -6px;
  width: 44px;
  height: 44px;
  border-radius: var(--radius-pill);
  color: var(--text-tertiary);
}

@media (hover: hover) and (pointer: fine) {
  .task-checklist-tick:hover {
    background: var(--surface-hover);
  }

  .task-checklist-tick:hover .task-checklist-box {
    box-shadow: inset 0 0 0 2px var(--text-tertiary);
  }

  .task-checklist-item.is-done .task-checklist-tick:hover .task-checklist-box {
    box-shadow: none;
  }
}

/* Duet's wavy rule between what Claude will do and what it knows: 26 px under the last step to its middle, 24 px on to the next heading's capitals. */
.task-wave {
  height: 8px;
  margin: 17px 0 0;
  background: var(--text-faint);
  opacity: 0.7;
  -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='15' height='8'%3E%3Cpath d='M0 4.6 Q3.75 1.4 7.5 4 T15 4' fill='none' stroke='black' stroke-width='1.2'/%3E%3C/svg%3E") repeat-x 0 50% / 15px 8px;
  mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='15' height='8'%3E%3Cpath d='M0 4.6 Q3.75 1.4 7.5 4 T15 4' fill='none' stroke='black' stroke-width='1.2'/%3E%3C/svg%3E") repeat-x 0 50% / 15px 8px;
}

.task-wave + .task-section {
  margin-top: 15px;
}

.task-updates {
  gap: 4px;
}

.task-update {
  display: flex;
  width: 100%;
  align-items: flex-start;
  gap: 12px;
  margin: 0 -8px;
  padding: 5px 8px;
  border-radius: 14px;
  color: var(--text-primary);
  font-size: 16px;
  line-height: 1.38;
  text-align: left;
  text-decoration: none;
  -webkit-tap-highlight-color: transparent;
  box-sizing: content-box;
}

.task-update.is-link:active,
.task-resource:active {
  background: var(--surface-hover);
}

.task-update-glyph {
  display: inline-flex;
  width: 20px;
  height: 22px;
  flex: none;
  align-items: center;
  justify-content: center;
  color: var(--text-secondary);
}

.task-update-glyph svg {
  width: 18px;
  height: 18px;
}

.task-update-dot {
  width: 6px;
  height: 6px;
  border-radius: var(--radius-pill);
  background: var(--text-tertiary);
}

/* Jo's own comment: a dot in the accent colour, where chats' updates have a grey one. */
.task-update-dot.is-you {
  background: var(--accent);
}

.task-update.is-comment {
  -webkit-touch-callout: none;
  user-select: none;
}

.task-update.is-comment:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.task-update.is-deleting {
  background: var(--surface-hover);
}

.task-comment-actions {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 6px;
  align-self: center;
}

.task-comment-delete,
.task-comment-keep {
  min-height: 32px;
  padding: 0 12px;
  border-radius: var(--radius-pill);
  font-size: 13.5px;
  font-weight: 600;
}

.task-comment-delete {
  background: color-mix(in srgb, var(--status-danger) 16%, transparent);
  color: var(--status-danger);
}

.task-comment-keep {
  color: var(--text-secondary);
}

.task-comment-delete:focus-visible,
.task-comment-keep:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.task-update-body {
  display: flex;
  min-width: 0;
  flex-direction: column;
}

.task-update-text {
  overflow-wrap: anywhere;
}

.task-update-source {
  color: var(--text-tertiary);
}

.task-update-time {
  color: var(--text-tertiary);
  font-size: 13.5px;
  line-height: 18px;
}

.task-resources {
  gap: 4px;
}

.task-resource {
  display: flex;
  width: 100%;
  min-height: 52px;
  align-items: center;
  gap: 12px;
  margin: 0 -8px;
  padding: 6px 8px;
  border-radius: 14px;
  color: var(--text-primary);
  text-align: left;
  text-decoration: none;
  -webkit-tap-highlight-color: transparent;
  box-sizing: content-box;
}

.task-resource-tile {
  display: inline-flex;
  width: 36px;
  height: 36px;
  flex: none;
  align-items: center;
  justify-content: center;
  border-radius: 11px;
  background: var(--surface-card);
  box-shadow: inset 0 0 0 1px var(--border-subtle);
  color: var(--text-secondary);
}

.task-resource-tile svg {
  width: 18px;
  height: 18px;
}

.task-resource-text {
  display: flex;
  min-width: 0;
  flex-direction: column;
}

.task-resource-title,
.task-resource-detail {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.task-resource-title {
  font-size: 15.5px;
  line-height: 21px;
}

.task-resource-detail {
  color: var(--text-tertiary);
  font-size: 13.5px;
  line-height: 18px;
}

.task-update:focus-visible,
.task-resource:focus-visible,
.task-meta-line:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@media (hover: hover) and (pointer: fine) {
  .task-update.is-link:hover,
  .task-resource:hover {
    background: var(--surface-hover);
  }

  .task-meta-line:hover {
    color: var(--text-secondary);
  }
}

/* What its chat was asked, folded under a quiet toggle. */
.task-asked {
  margin-top: 20px;
  color: var(--text-tertiary);
  font-size: 14px;
}

.task-asked-toggle {
  display: inline-flex;
  min-height: 36px;
  align-items: center;
  gap: 6px;
  color: var(--text-tertiary);
  list-style: none;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}

.task-asked-toggle::-webkit-details-marker {
  display: none;
}

.task-asked-chevron {
  width: 15px;
  height: 15px;
  flex: none;
  transition: transform 160ms ease;
}

.task-asked[open] .task-asked-chevron {
  transform: rotate(90deg);
}

.task-asked-toggle:focus-visible {
  border-radius: 8px;
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

/* What the chat was sent, as a quiet card, rendered as a reply is. */
.task-asked-text {
  margin-top: 4px;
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

.task-asked-text :deep(> :first-child) {
  margin-top: 0;
}

.task-asked-text :deep(> :last-child) {
  margin-bottom: 0;
}

.task-asked-text :deep(:is(p, ul, ol)) {
  margin: 0 0 0.6em;
}

.task-asked-text :deep(:is(ul, ol)) {
  padding-left: 1.3em;
}

.task-asked-text :deep(ul) {
  list-style: disc;
}

.task-asked-text :deep(ol) {
  list-style: decimal;
}

@media (hover: hover) and (pointer: fine) {
  .task-asked-toggle:hover {
    color: var(--text-secondary);
  }
}

@media (prefers-reduced-motion: reduce) {
  .task-glyph-working {
    animation: none;
  }
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
</style>
