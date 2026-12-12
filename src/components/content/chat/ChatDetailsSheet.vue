<script setup lang="ts">
import { computed, ref, toRef, watch } from 'vue'
import { DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle, VisuallyHidden } from 'reka-ui'
import BottomSheet from '@/components/ui/sheet/BottomSheet.vue'
import type { UiMessage } from '../../../types/codex'
import type { OpenChatContext } from '../../../utils/conversationMessages'
import { setThreadName, type AvailableModel } from '../../../api/codexGateway'
import { useCloseOnLeave } from '../../../composables/useCloseOnLeave'
import { shortModelLabel } from '../../../utils/phoneChrome'
import ChatDetailsBody, { type ChatDetailsView } from './ChatDetailsBody.vue'
import {
  changesFrom, decisionsFrom, goalFrom, modelLabel, outcomeFrom, workSummaryFor, type ChangedFile,
} from './chatDetails'
import { formatStreamTime, type TurnTimes } from './streamMarks'
import type { ChatPlan } from './plan'
import { useChatDone } from './useChatDone'

/**
 * The chat details (Duet's task sheet): the goal or outcome, what the agent is
 * doing or did, decisions, changes and the session. A bottom sheet on phones
 * and a panel on the right on wider screens.
 */
const props = defineProps<{
  open: boolean
  threadId: string
  /** The open chat's messages, including the steps folded into work logs. */
  messages: UiMessage[]
  turnTimes: ReadonlyMap<string, TurnTimes>
  plan: ChatPlan | null
  liveTurnId: string | null
  running: boolean
  context: OpenChatContext | null
  /** The composer's model list; its labels name "claude-default" as "Opus 5.5". */
  modelOptions: AvailableModel[]
  agentName: string
  /** The to-do this chat was started from; its words are the goal. */
  todoText: string
  sheet: boolean
}>()

const emit = defineEmits<{ close: []; openFile: [file: ChangedFile] }>()

/** The chat's model as the composer names it ("Opus 5.5"), falling back to a name read from the id. */
function displayModel(model: string): string {
  const option = props.modelOptions.find((candidate) => candidate.id === model)
  return option?.label ? shortModelLabel(option.label) : modelLabel(model)
}

const done = useChatDone(toRef(props, 'threadId'))
watch(() => props.open, (open) => { if (open) void done.refresh() }, { immediate: true })

/** A new name, shown at once while the chat list catches up. */
const renamed = ref<{ threadId: string; title: string } | null>(null)
const renamedTitle = computed(() => renamed.value?.threadId === props.threadId ? renamed.value.title : '')

function clock(ms: number | null): string {
  if (!ms) return ''
  return formatStreamTime(ms).replace(/^Today /u, '')
}

const view = computed<ChatDetailsView>(() => {
  const thread = props.context?.thread ?? null
  const messages = props.messages
  const firstPrompt = messages.find((message) => message.role === 'user' && message.text.trim())?.text ?? thread?.preview ?? ''
  const goal = props.todoText || goalFrom(firstPrompt)
  const outcome = props.running ? '' : outcomeFrom(messages, props.liveTurnId)
  const lastTurnId = [...messages].reverse().find((message) => message.turnId)?.turnId ?? null
  const lastTurnMessages = lastTurnId ? messages.filter((message) => message.turnId === lastTurnId) : []
  const updatedMs = thread ? Date.parse(thread.updatedAtIso) : Number.NaN
  const helpers = new Map<string, { id: string; name: string; task: string; status: string }>()
  for (const message of messages) {
    const activity = message.subAgentActivity
    if (!activity) continue
    helpers.set(message.id, { id: message.id, name: activity.name, task: activity.task ?? '', status: activity.statusLabel ?? '' })
  }
  const context = props.context
  const createdMs = thread ? Date.parse(thread.createdAtIso) : Number.NaN
  const session = [
    { label: 'Runs with', value: props.agentName },
    ...(context?.model ? [{ label: 'Model', value: displayModel(context.model) }] : []),
    ...(context?.reasoningEffort ? [{ label: 'Effort', value: context.reasoningEffort.charAt(0).toUpperCase() + context.reasoningEffort.slice(1) }] : []),
    ...(thread?.cwd ? [{ label: 'Folder', value: thread.cwd }] : []),
    ...(Number.isFinite(createdMs) ? [{ label: 'Started', value: new Date(createdMs).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }).replace(/\b(am|pm)\b/giu, (part) => part.toLowerCase()) }] : []),
  ]
  const doneAt = done.doneAtIso.value
  return {
    threadId: props.threadId,
    title: renamedTitle.value || thread?.title || 'Chat',
    summary: outcome || goal,
    lastUpdated: Number.isFinite(updatedMs) ? `Last updated ${clock(updatedMs)}` : '',
    heading: props.running || !outcome ? `What ${props.agentName} is doing` : `What ${props.agentName} did`,
    steps: props.plan?.steps ?? [],
    planNote: props.plan?.explanation ?? '',
    workSummary: workSummaryFor(lastTurnMessages, lastTurnId ? props.turnTimes.get(lastTurnId) : undefined),
    decisions: decisionsFrom(messages, props.turnTimes, props.liveTurnId).map((decision) => ({ ...decision, time: clock(decision.atMs) })),
    changes: changesFrom(messages),
    session,
    helpers: [...helpers.values()],
    backgroundTasks: context?.backgroundTasks ?? [],
    done: doneAt !== null,
    doneLabel: doneAt ? `Marked done ${clock(Date.parse(doneAt))}` : '',
    doneBusy: done.busy.value,
    doneError: done.error.value,
  }
})

async function rename(name: string): Promise<void> {
  const threadId = props.threadId
  const previous = renamed.value
  renamed.value = { threadId, title: name }
  try {
    await setThreadName(threadId, name)
  } catch {
    renamed.value = previous
  }
}

function setOpen(open: boolean): void {
  if (!open) emit('close')
}

// The panel on a wide screen leaves with the screen it opened on, as the phone's sheet does.
useCloseOnLeave(() => props.open && !props.sheet, () => emit('close'))
</script>

<template>
  <BottomSheet
    v-if="sheet"
    :open="open"
    :title="view.title"
    hide-header
    max-height="94dvh"
    @update:open="setOpen"
  >
    <div data-chat-details>
      <ChatDetailsBody
        :view="view"
        can-rename
        @close="emit('close')"
        @toggle-done="done.setDone(!view.done)"
        @rename="rename"
        @open-file="emit('openFile', $event)"
      />
    </div>
  </BottomSheet>
  <DialogRoot v-else :open="open" @update:open="setOpen">
    <DialogPortal>
      <DialogOverlay class="chat-details-overlay" />
      <DialogContent class="chat-details-panel" data-chat-details data-chat-details-scroll @open-auto-focus.prevent>
        <VisuallyHidden>
          <DialogTitle>{{ view.title }}</DialogTitle>
          <DialogDescription>Chat details</DialogDescription>
        </VisuallyHidden>
        <ChatDetailsBody
          :view="view"
          can-rename
          @close="emit('close')"
          @toggle-done="done.setDone(!view.done)"
          @rename="rename"
          @open-file="emit('openFile', $event)"
        />
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<style>
/* Portaled to the body, so not scoped. */
.chat-details-overlay {
  position: fixed;
  inset: 0;
  z-index: 60;
  background: color-mix(in srgb, var(--overlay) 55%, transparent);
}

.chat-details-overlay[data-state='open'] {
  animation: chat-details-fade 160ms ease-out;
}

.chat-details-panel {
  position: fixed;
  z-index: 61;
  top: 8px;
  right: 8px;
  bottom: 8px;
  width: min(460px, calc(100vw - 32px));
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 16px 22px 22px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-card);
  background: var(--surface-sheet);
  box-shadow: var(--shadow-float);
  color: var(--text-primary);
  outline: none;
}

.chat-details-panel[data-state='open'] {
  animation: chat-details-slide 220ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

@keyframes chat-details-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}

@keyframes chat-details-slide {
  from { opacity: 0; transform: translateX(24px); }
  to { opacity: 1; transform: translateX(0); }
}

@media (prefers-reduced-motion: reduce) {
  .chat-details-panel[data-state='open'],
  .chat-details-overlay[data-state='open'] {
    animation: none;
  }
}
</style>
