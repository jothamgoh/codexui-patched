<script setup lang="ts">
import { computed } from 'vue'
import type { ChatMailPart } from '../../../utils/chatMail'
import type { CheckInPart } from '../../../utils/checkIns'
import type { InboxReply } from '../../../utils/inbox'
import type { RepeatNote } from '../../../utils/scheduleParts'
import type { TaskMessage } from '../../../utils/taskMessages'
import type { TaskNote } from '../../../utils/taskNotes'
import InboxReplyNote from './InboxReplyNote.vue'
import RelayedMessageBubble from './RelayedMessageBubble.vue'
import RepeatRunNote from './RepeatRunNote.vue'
import TaskUpdateNote from './TaskUpdateNote.vue'

/**
 * A message CodexUI sent the chat with a [Task] note, a [Repeat] run, a [From …] message or a
 * [Check-in] in it, part by part in order: each note as a task update, each run as a small marker,
 * each message from another chat in a bubble that names its sender, each check-in as one quiet line
 * with its time, and the user's inbox answers between them in a bubble of their own, as an
 * answers-only message shows them.
 */
const props = defineProps<{
  parts: ChatMailPart[]
}>()
const emit = defineEmits<{ openCard: [cardId: string] }>()

type Group =
  | { kind: 'task'; note: TaskNote }
  | { kind: 'repeat'; repeat: RepeatNote }
  | { kind: 'message'; message: TaskMessage }
  | { kind: 'checkIn'; checkIn: CheckInPart }
  | { kind: 'inbox'; replies: InboxReply[] }

const groups = computed(() => props.parts.reduce<Group[]>((list, part) => {
  const last = list.at(-1)
  if (part.kind === 'task') list.push({ kind: 'task', note: part.note })
  else if (part.kind === 'repeat') list.push({ kind: 'repeat', repeat: part.repeat })
  else if (part.kind === 'message') list.push({ kind: 'message', message: part.message })
  else if (part.kind === 'checkIn') list.push({ kind: 'checkIn', checkIn: part.checkIn })
  else if (last?.kind === 'inbox') last.replies.push(part.reply)
  else list.push({ kind: 'inbox', replies: [part.reply] })
  return list
}, []))
</script>

<template>
  <div class="chat-mail" data-chat-mail>
    <template v-for="(group, index) in groups" :key="index">
      <TaskUpdateNote v-if="group.kind === 'task'" :note="group.note" />
      <RepeatRunNote v-else-if="group.kind === 'repeat'" :repeat="group.repeat" />
      <RelayedMessageBubble v-else-if="group.kind === 'message'" :message="group.message" />
      <p v-else-if="group.kind === 'checkIn'" class="chat-mail-check-in" :title="group.checkIn.when" data-check-in>
        Check-in · {{ group.checkIn.time }}
      </p>
      <div v-else class="chat-mail-inbox">
        <InboxReplyNote :replies="group.replies" @open="emit('openCard', $event)" />
      </div>
    </template>
  </div>
</template>

<style scoped>
.chat-mail {
  display: flex;
  width: 100%;
  flex-direction: column;
  gap: 12px;
}

/* A check-in CodexUI sent: one quiet line across the feed. */
.chat-mail-check-in {
  align-self: center;
  margin: 0;
  color: var(--text-tertiary);
  font-size: 13px;
  line-height: 18px;
}

/* As a message of inbox answers alone shows them: in the user's bubble. */
.chat-mail-inbox {
  width: max-content;
  max-width: min(85%, 600px);
  align-self: flex-end;
  padding: 10px 16px;
  border-radius: var(--radius-bubble);
  background: var(--bubble-user-bg);
  color: var(--bubble-user-fg);
}
</style>
