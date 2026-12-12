<script setup lang="ts">
import { ChevronRight, Inbox } from '@lucide/vue'
import type { InboxReply } from '../../../utils/inbox'
import { plainInboxHeadline } from '../../../utils/inboxCards'

/**
 * Jo's answer from the inbox, as the chat received it ("[Inbox] Approved your review … (card
 * ibx_…)"), shown in words: a small Inbox label, what he answered, and what he wrote. Each
 * answer opens its card.
 */
defineProps<{ replies: InboxReply[] }>()
const emit = defineEmits<{ open: [cardId: string] }>()
</script>

<template>
  <div class="inbox-reply" data-inbox-reply>
    <p class="inbox-reply-label">
      <Inbox aria-hidden="true" />
      <span>{{ replies.length === 1 ? 'Your answer' : 'Your answers' }}</span>
    </p>
    <div v-for="(reply, index) in replies" :key="`${reply.cardId}:${index.toString()}`" class="inbox-reply-entry">
      <button v-if="reply.cardId" type="button" class="inbox-reply-headline is-link" @click="emit('open', reply.cardId)">
        <span>{{ plainInboxHeadline(reply.headline) }}</span>
        <ChevronRight class="inbox-reply-chevron" aria-hidden="true" />
      </button>
      <p v-else class="inbox-reply-headline">{{ plainInboxHeadline(reply.headline) }}</p>
      <p v-if="reply.comment" class="inbox-reply-comment">{{ reply.comment }}</p>
    </div>
  </div>
</template>

<style scoped>
.inbox-reply {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.inbox-reply-label {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  line-height: 18px;
  opacity: 0.72;
}

.inbox-reply-label svg {
  width: 15px;
  height: 15px;
}

.inbox-reply-entry + .inbox-reply-entry {
  padding-top: 8px;
  border-top: 1px solid color-mix(in srgb, currentColor 16%, transparent);
}

.inbox-reply-headline {
  display: flex;
  width: 100%;
  align-items: flex-start;
  gap: 6px;
  margin: 0;
  color: inherit;
  font: inherit;
  font-weight: 600;
  text-align: left;
  overflow-wrap: anywhere;
}

/* A 44 px target around a one-line link, without moving the text. */
.inbox-reply-headline.is-link {
  min-height: 44px;
  margin: -10px 0;
  padding: 10px 0;
  -webkit-tap-highlight-color: transparent;
}

@media (hover: hover) and (pointer: fine) {
  .inbox-reply-headline.is-link:hover span {
    text-decoration: underline;
    text-decoration-color: color-mix(in srgb, currentColor 40%, transparent);
    text-underline-offset: 3px;
  }
}

.inbox-reply-headline.is-link:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
  border-radius: 6px;
}

.inbox-reply-chevron {
  width: 16px;
  height: 16px;
  flex: none;
  margin-top: 0.2em;
  opacity: 0.7;
}

.inbox-reply-comment {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
