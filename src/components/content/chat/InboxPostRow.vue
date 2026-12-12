<script setup lang="ts">
import { computed } from 'vue'
import { ChevronRight } from '@lucide/vue'
import { useInboxCards } from '../../../composables/useInboxCards'
import { useRelativeTimeClock } from '../../../composables/useRelativeTimeClock'
import type { InboxKind } from '../../../types/inbox'
import type { UiInboxPostCall } from '../../../types/codex'
import { inboxCardStatus, INBOX_KIND_LABELS } from '../../../utils/inboxCards'
import type { InboxState } from '../../../utils/notificationActivity'
import InboxGlyph from '../inbox/InboxGlyph.vue'

/**
 * A card the chat put in Jo's inbox, where the chat posted it: its kind, its title and how it
 * stands now ("Waiting for you", "You chose: Postgres", "Approved"), kept live from the
 * inbox. A tap opens the card's sheet.
 */
const props = defineProps<{ call: UiInboxPostCall }>()
const emit = defineEmits<{ open: [cardId: string] }>()

const inbox = useInboxCards()
const now = useRelativeTimeClock()
const item = computed(() => props.call.cardId ? inbox.itemById(props.call.cardId) : undefined)
const kind = computed<InboxKind | ''>(() => item.value?.kind ?? (props.call.kind in INBOX_KIND_LABELS ? props.call.kind as InboxKind : ''))
const title = computed(() => item.value?.title || props.call.title || 'A card for your inbox')

const presentation = computed((): { state: InboxState; status: string } => {
  const call = props.call
  if (call.status === 'inProgress') return { state: 'working', status: 'Posting to your inbox…' }
  if (call.status === 'failed') return { state: 'failed', status: `Couldn't post${call.resultText ? `: ${call.resultText}` : ''}` }
  const card = item.value
  if (!card) return { state: 'finished', status: inbox.loaded.value ? 'In your inbox' : '' }
  if (card.status === 'resolved') {
    return { state: card.delivery.state === 'failed' ? 'failed' : 'done', status: inboxCardStatus(card, now.value) }
  }
  if (card.status === 'withdrawn') return { state: 'finished', status: 'Replaced' }
  const status = inboxCardStatus(card, now.value)
  if (status !== 'Waiting for you') return { state: 'paused', status }
  return { state: card.kind === 'decision' ? 'needs_answer' : card.kind === 'fyi' ? 'finished' : 'ready', status }
})

const tone = computed(() => kind.value === 'decision' ? 'attention' : kind.value === 'fyi' || kind.value === '' ? 'quiet' : 'ready')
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
        <span class="inbox-post-kind" :class="`is-${tone}`">{{ kind ? INBOX_KIND_LABELS[kind] : 'Inbox' }}</span>
        <span v-if="presentation.status" class="inbox-post-status"><span aria-hidden="true"> · </span>{{ presentation.status }}</span>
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
