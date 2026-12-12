<script setup lang="ts">
import { computed } from 'vue'
import type { ChatMailPart } from '../../../utils/chatMail'
import type { InboxReply } from '../../../utils/inbox'
import type { TaskNote } from '../../../utils/taskNotes'
import InboxReplyNote from './InboxReplyNote.vue'
import TaskUpdateNote from './TaskUpdateNote.vue'

/**
 * A message CodexUI sent the chat with at least one [Task] note in it, part by part in order: each
 * note as a task update, and the user's inbox answers between them in a bubble of their own, as
 * an answers-only message shows them.
 */
const props = defineProps<{
  parts: ChatMailPart[]
  /** The chat a task was started as, for notes that do not name it. */
  chatIdFor: (todoId: string) => string
}>()
const emit = defineEmits<{ openCard: [cardId: string] }>()

type Group = { kind: 'task'; note: TaskNote } | { kind: 'inbox'; replies: InboxReply[] }

const groups = computed(() => props.parts.reduce<Group[]>((list, part) => {
  const last = list.at(-1)
  if (part.kind === 'task') list.push({ kind: 'task', note: part.note })
  else if (last?.kind === 'inbox') last.replies.push(part.reply)
  else list.push({ kind: 'inbox', replies: [part.reply] })
  return list
}, []))
</script>

<template>
  <div class="chat-mail" data-chat-mail>
    <template v-for="(group, index) in groups" :key="index">
      <TaskUpdateNote v-if="group.kind === 'task'" :note="group.note" :chat-id="chatIdFor(group.note.todoId)" />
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
</style>
