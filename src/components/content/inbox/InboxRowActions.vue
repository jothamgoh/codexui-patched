<template>
  <BottomSheet :open="row !== null" title="More" @update:open="!$event && emit('close')">
    <template v-if="row">
      <div class="inbox-actions-item">
        <p class="inbox-actions-title">{{ row.title }}</p>
        <p class="inbox-actions-line">
          <span :class="`is-${INBOX_STATE_TONES[row.state]}`">{{ row.stateLabel }}</span><template v-if="row.context"> · {{ row.context }}</template><template v-if="row.update"> · {{ row.update }}</template>
        </p>
      </div>
      <div class="inbox-actions-group">
        <button v-if="row.doneAction" type="button" class="inbox-action" :class="{ 'is-mark-done': row.doneAction === 'mark_done' }" @click="emit('toggleDone')">
          <CircleCheck v-if="row.doneAction === 'mark_done'" />
          <RotateCcw v-else />
          {{ row.doneAction === 'mark_done' ? 'Mark done' : 'Mark not done' }}
        </button>
        <button v-if="row.item" type="button" class="inbox-action" @click="emit('toggleUnread')">
          <MailOpen v-if="row.unread" />
          <Mail v-else />
          {{ row.unread ? 'Mark read' : 'Mark unread' }}
        </button>
        <button v-if="row.item && !board" type="button" class="inbox-action" @click="emit('togglePin')">
          <PinOff v-if="row.pinned" />
          <Pin v-else />
          {{ row.pinned ? 'Unpin' : 'Pin' }}
        </button>
        <button v-if="board" type="button" class="inbox-action" @click="emit('viewBoard')">
          <SquareKanban />
          View board
        </button>
        <button v-if="dismissable" type="button" class="inbox-action is-danger" @click="emit('dismiss')">
          <X />
          Dismiss
        </button>
        <button
          v-if="row.item && !board"
          type="button"
          class="inbox-action is-danger"
          :class="{ 'is-confirming': deleteLabel !== 'Delete chat' }"
          :disabled="deleteLabel === 'Deleting…'"
          @click="emit('delete')"
        >
          <Trash2 />
          {{ deleteLabel }}
        </button>
      </div>
    </template>
  </BottomSheet>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { CircleCheck, Mail, MailOpen, Pin, PinOff, RotateCcw, SquareKanban, Trash2, X } from '@lucide/vue'
import BottomSheet from '@/components/ui/sheet/BottomSheet.vue'
import { INBOX_STATE_TONES, type InboxRow } from '../../../utils/notificationActivity'

/**
 * An inbox row's actions in a bottom sheet, as Duet's More sheet: the row on a card,
 * then Mark done, Mark unread, Pin, View board, Dismiss and Delete chat. Deleting takes
 * a second tap.
 */
const props = defineProps<{
  row: InboxRow | null
  dismissable: boolean
  /** "Delete chat", then "Confirm delete" after the first tap, then "Deleting…". */
  deleteLabel: string
}>()

const emit = defineEmits<{
  (event: 'close'): void
  (event: 'toggleDone'): void
  (event: 'toggleUnread'): void
  (event: 'togglePin'): void
  (event: 'viewBoard'): void
  (event: 'dismiss'): void
  (event: 'delete'): void
}>()

const board = computed(() => Boolean(props.row?.item?.projectBoard) || props.row?.target.kind === 'board_work')
</script>

<style scoped>
.inbox-actions-item {
  margin-bottom: 12px;
  padding: 14px 16px;
  border-radius: 18px;
  background: var(--surface-card);
}

.inbox-actions-title {
  margin: 0;
  overflow: hidden;
  color: var(--text-primary);
  font-size: 16px;
  font-weight: 600;
  line-height: 22px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.inbox-actions-line {
  margin: 2px 0 0;
  overflow: hidden;
  color: var(--text-tertiary);
  font-size: 14px;
  line-height: 20px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.is-working {
  color: var(--status-working, #6da7ec);
}

.is-ready {
  color: var(--status-ready);
}

.is-attention {
  color: var(--status-attention);
}

.is-danger {
  color: var(--status-danger);
}

/* One card of rows split by thin gaps of the sheet's colour, as in Duet. */
.inbox-actions-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
  overflow: hidden;
  border-radius: 18px;
}

.inbox-action {
  display: flex;
  min-height: 56px;
  align-items: center;
  gap: 14px;
  padding: 0 16px;
  background: var(--surface-card);
  color: var(--text-primary);
  font-size: 17px;
  text-align: left;
  -webkit-tap-highlight-color: transparent;
}

.inbox-action:active {
  background: var(--surface-hover);
}

.inbox-action:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.inbox-action svg {
  width: 20px;
  height: 20px;
  flex: none;
}

.inbox-action.is-danger {
  color: var(--status-danger);
}

.inbox-action.is-mark-done svg {
  color: var(--status-ready);
}

.inbox-action.is-confirming {
  background: color-mix(in srgb, var(--status-danger) 16%, var(--surface-card));
  font-weight: 600;
}

.inbox-action:disabled {
  opacity: 0.6;
}
</style>
