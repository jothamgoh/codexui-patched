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
import ScheduledRunNote from './ScheduledRunNote.vue'
import TaskUpdateNote from './TaskUpdateNote.vue'

/**
 * A message CodexUI sent the chat with a [Task] note, a [Repeat] run, a [From …] message or a
 * [Check-in] in it, part by part in order: each note as a task update, each run and each check-in
 * as a small marker that opens to what the chat was sent, each message from another chat in a
 * bubble that names its sender, and the user's inbox answers between them in a bubble of their own,
 * as an answers-only message shows them.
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
      <ScheduledRunNote
        v-else-if="group.kind === 'repeat'"
        kind="repeat"
        :label="`Repeats ${group.repeat.when}`"
        :detail="`run ${group.repeat.run}`"
        :text="group.repeat.text"
      />
      <RelayedMessageBubble v-else-if="group.kind === 'message'" :message="group.message" />
      <ScheduledRunNote
        v-else-if="group.kind === 'checkIn'"
        kind="checkIn"
        label="Check-in"
        :detail="group.checkIn.time"
        :title="group.checkIn.when"
        :text="group.checkIn.text"
      />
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
