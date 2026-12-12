<script setup lang="ts">
import { computed } from 'vue'
import type { ChatMailPart } from '../../../utils/chatMail'
import type { InboxReply } from '../../../utils/inbox'
import type { TaskMessage } from '../../../utils/taskMessages'
import type { TaskNote } from '../../../utils/taskNotes'
import InboxReplyNote from './InboxReplyNote.vue'
import TaskUpdateNote from './TaskUpdateNote.vue'

/**
 * A message CodexUI sent the chat with a [Task] note or a [From …] message in it, part by part in
 * order: each note as a task update, each message from another chat in a bubble that names its
 * sender, and the user's inbox answers between them in a bubble of their own, as an answers-only
 * message shows them.
 */
const props = defineProps<{
  parts: ChatMailPart[]
  /** The chat a task was started as, for notes that do not name it. */
  chatIdFor: (todoId: string) => string
}>()
const emit = defineEmits<{ openCard: [cardId: string] }>()

type Group = { kind: 'task'; note: TaskNote } | { kind: 'message'; message: TaskMessage } | { kind: 'inbox'; replies: InboxReply[] }

const groups = computed(() => props.parts.reduce<Group[]>((list, part) => {
  const last = list.at(-1)
  if (part.kind === 'task') list.push({ kind: 'task', note: part.note })
  else if (part.kind === 'message') list.push({ kind: 'message', message: part.message })
  else if (last?.kind === 'inbox') last.replies.push(part.reply)
  else list.push({ kind: 'inbox', replies: [part.reply] })
  return list
}, []))
</script>

<template>
  <div class="chat-mail" data-chat-mail>
    <template v-for="(group, index) in groups" :key="index">
      <TaskUpdateNote v-if="group.kind === 'task'" :note="group.note" :chat-id="chatIdFor(group.note.todoId)" />
      <div v-else-if="group.kind === 'message'" class="chat-mail-inbox" data-chat-mail-message>
        <p class="chat-mail-from">From {{ group.message.from.kind }} “{{ group.message.from.name }}”</p>
        <p class="chat-mail-text">{{ group.message.text }}</p>
      </div>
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

.chat-mail-from {
  margin: 0 0 4px;
  font-size: 12px;
  opacity: 0.75;
}

.chat-mail-text {
  margin: 0;
  white-space: pre-wrap;
}
</style>
