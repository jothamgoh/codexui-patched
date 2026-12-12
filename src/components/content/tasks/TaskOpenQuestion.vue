<template>
  <div class="task-question-place">
    <!-- Outside the question, which leaves once answered while Undo can still take it back. -->
    <InboxUndoToast class="task-question-undo" :offer="undoOffer" @undo="undo" @expire="inbox.sendWaitingAnswer()" />
    <section v-if="question" class="task-question" data-task-open-question :aria-label="`Waiting for you: ${question.title}`">
      <div class="task-question-head">
        <p class="task-question-kind"><span>Decision</span> · Waiting for you</p>
        <button type="button" class="task-question-hide" aria-label="Hide until the task asks again" title="Hide" @click="hidden.add(question.id)">
          <X aria-hidden="true" />
        </button>
      </div>
      <button type="button" class="task-question-title" @click="inbox.openCard(question.id)">{{ question.title }}</button>
      <InboxCardOptions v-if="options.length > 0" class="task-question-options" :title="question.title" :options="options" @choose="inbox.chooseLater(question, $event)" />
      <button v-else type="button" class="task-question-answer" @click="inbox.openCard(question.id)">Answer</button>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive } from 'vue'
import { X } from '@lucide/vue'
import { useInboxCards } from '../../../composables/useInboxCards'
import type { OpenInboxItem } from '../../../types/inbox'
import { orderedInboxOptions } from '../../../utils/inboxCards'
import InboxCardOptions from '../inbox/InboxCardOptions.vue'
import InboxUndoToast from '../inbox/InboxUndoToast.vue'

/**
 * A started task's open question, pinned above its reply bar as in Duet: the newest decision its
 * chat put in the inbox, answered with one tap (Undo takes it back for a few seconds), or opened
 * as its card for a typed answer. Hide tucks it away until the chat asks something new.
 */
const props = defineProps<{ threadId: string }>()

const inbox = useInboxCards()
const hidden = reactive(new Set<string>())

const question = computed((): OpenInboxItem | null => {
  const answering = inbox.answeringIds.value
  const open = inbox.items.value.filter((item): item is OpenInboxItem => item.status === 'open'
    && item.kind === 'decision'
    && item.threadId === props.threadId
    && !item.snoozedUntilIso
    && !answering.has(item.id)
    && !hidden.has(item.id))
  return open.sort((left, right) => right.createdAtIso.localeCompare(left.createdAtIso))[0] ?? null
})

const options = computed(() => question.value ? orderedInboxOptions(question.value.options, question.value.recommendation) : [])

const undoOffer = computed(() => {
  const waiting = inbox.waitingAnswer.value
  return waiting ? { id: `task-question:${waiting.id.toString()}`, message: waiting.message } : null
})

function undo(): void {
  const waiting = inbox.waitingAnswer.value
  if (waiting) inbox.undoWaitingAnswer(waiting.id)
}
</script>

<style scoped>
.task-question-place {
  position: relative;
  width: 100%;
}

.task-question {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
  max-width: var(--chat-column-width, 760px);
  margin: 0 auto 8px;
  padding: 12px 8px 4px 16px;
  border-radius: var(--radius-card);
  background: var(--surface-card);
  box-shadow: inset 0 0 0 1px var(--border-subtle);
}

:global(html[data-theme='dark'] .task-question) {
  box-shadow: none;
}

.task-question-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.task-question-kind {
  margin: 0;
  color: var(--text-tertiary);
  font-size: 13px;
  line-height: 18px;
}

.task-question-kind span {
  color: var(--status-attention);
  font-weight: 600;
}

.task-question-hide {
  display: inline-flex;
  width: 36px;
  height: 36px;
  flex: none;
  align-items: center;
  justify-content: center;
  margin: -8px 0 -8px;
  border-radius: var(--radius-pill);
  color: var(--text-tertiary);
}

.task-question-hide svg {
  width: 18px;
  height: 18px;
}

.task-question-title {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  padding-right: 8px;
  color: var(--text-primary);
  font-size: 16px;
  font-weight: 600;
  line-height: 22px;
  text-align: left;
}

/* The options run in one swipeable row, so the question stays short above the reply bar. */
.task-question-options {
  flex-wrap: nowrap;
  overflow-x: auto;
  padding: 2px 8px 10px 0;
  scrollbar-width: none;
}

.task-question-options::-webkit-scrollbar {
  display: none;
}

.task-question-options :deep(.inbox-card-option) {
  flex: none;
}

.task-question-answer {
  align-self: flex-start;
  min-height: 44px;
  margin-bottom: 8px;
  padding: 0 20px;
  border-radius: var(--radius-pill);
  background: var(--surface-inverse);
  color: var(--content-bg);
  font-size: 15px;
  font-weight: 600;
}

.task-question-undo {
  position: absolute;
  right: 0;
  bottom: calc(100% + 8px);
  left: 0;
}

.task-question-hide:focus-visible,
.task-question-title:focus-visible,
.task-question-answer:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
</style>
