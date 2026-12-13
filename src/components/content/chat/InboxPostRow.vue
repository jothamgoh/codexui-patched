<script setup lang="ts">
import { computed } from 'vue'
import { ChevronRight } from '@lucide/vue'
import { useInboxCards } from '../../../composables/useInboxCards'
import { useRelativeTimeClock } from '../../../composables/useRelativeTimeClock'
import type { UiInboxPostCall } from '../../../types/codex'
import { inboxCardStatus } from '../../../utils/inboxCards'
import type { InboxState } from '../../../utils/notificationActivity'
import InboxGlyph from '../inbox/InboxGlyph.vue'

/**
 * A card the chat posted for Jo, where the chat posted it: its title, and what it needs now, how
 * it was answered or why the chat closed it ("Needs your answer", "You chose: Postgres", "Closed ·
 * You answered in chat"), kept live from Tasks. The chat closing a card shows as a row of its own,
 * where it closed it. A tap opens the card's sheet.
 */
const props = defineProps<{ call: UiInboxPostCall }>()
const emit = defineEmits<{ open: [cardId: string] }>()

const inbox = useInboxCards()
const now = useRelativeTimeClock()
const item = computed(() => props.call.cardId ? inbox.itemById(props.call.cardId) : undefined)
const closing = computed(() => props.call.action === 'close')
const title = computed(() => item.value?.title || props.call.title || (closing.value ? 'A card' : 'A card for you'))

const presentation = computed((): { state: InboxState; status: string } => {
  const call = props.call
  if (call.status === 'inProgress') return { state: 'working', status: closing.value ? 'Closing the card…' : 'Posting a card…' }
  if (call.status === 'failed') return { state: 'failed', status: `Couldn't ${closing.value ? 'close' : 'post'} the card${call.resultText ? `: ${call.resultText}` : ''}` }
  const card = item.value
  if (!card) return { state: closing.value ? 'done' : 'finished', status: inbox.loaded.value ? (closing.value ? 'Closed' : 'Posted to Tasks') : '' }
  const status = inboxCardStatus(card, now.value)
  if (card.status === 'resolved') return { state: card.delivery.state === 'failed' ? 'failed' : 'done', status }
  if (card.status === 'withdrawn') return { state: 'finished', status }
  if (card.status === 'closed') return { state: 'done', status }
  if (Date.parse(card.snoozedUntilIso) > now.value) return { state: 'paused', status }
  return { state: card.kind === 'decision' ? 'needs_answer' : card.kind === 'fyi' ? 'finished' : 'ready', status }
})

/** The line takes the colour of what the card needs now: amber for an answer, green for a review. */
const tone = computed(() => presentation.value.state === 'needs_answer' ? 'attention' : presentation.value.state === 'ready' ? 'ready' : 'quiet')
</script>

<template>
  <component
    :is="call.cardId ? 'button' : 'div'"
    :type="call.cardId ? 'button' : undefined"
    class="inbox-post"
    data-inbox-post
    :data-card-id="call.cardId || undefined"
    @click="call.cardId && emit('open', call.cardId)"
  >
    <InboxGlyph :state="presentation.state" class="inbox-post-glyph" />
    <span class="inbox-post-copy">
      <span class="inbox-post-line">
        <span class="inbox-post-kind" :class="`is-${tone}`">{{ presentation.status || '\u00a0' }}</span>
      </span>
      <span class="inbox-post-title">{{ title }}</span>
    </span>
    <ChevronRight v-if="call.cardId" class="inbox-post-chevron" aria-hidden="true" />
  </component>
</template>

<style scoped>
.inbox-post {
  display: flex;
  width: min(100%, 520px);
  align-self: flex-start;
  align-items: center;
  gap: 12px;
  padding: 12px 12px 12px 14px;
  border-radius: 18px;
  background: var(--surface-card);
  box-shadow: inset 0 0 0 1px var(--border-subtle);
  color: var(--text-primary);
  text-align: left;
  -webkit-tap-highlight-color: transparent;
}

html[data-theme='dark'] .inbox-post {
  box-shadow: none;
}

button.inbox-post:active {
  background: var(--surface-hover);
}

button.inbox-post:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.inbox-post-glyph {
  align-self: flex-start;
  margin-top: 1px;
}

.inbox-post-copy {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 2px;
}

/* One line, so the card keeps its height while its status changes. */
.inbox-post-line {
  overflow: hidden;
  color: var(--text-tertiary);
  font-size: 14px;
  line-height: 20px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.inbox-post-kind {
  font-weight: 600;
}

.inbox-post-kind.is-attention {
  color: var(--status-attention);
}

.inbox-post-kind.is-ready {
  color: var(--status-ready);
}

.inbox-post-title {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  font-size: 16px;
  font-weight: 600;
  line-height: 22px;
  overflow-wrap: anywhere;
}

.inbox-post-chevron {
  width: 18px;
  height: 18px;
  flex: none;
  color: var(--text-tertiary);
}

@media (hover: hover) and (pointer: fine) {
  button.inbox-post:hover {
    background: var(--surface-hover);
  }
}
</style>
