import { Copy, GitFork, Reply, Undo2 } from '@lucide/vue'
import type { MessageMenuAction } from './useMessageMenu'

export const MESSAGE_ACTION_LABELS: Record<MessageMenuAction, string> = {
  reply: 'Reply',
  copy: 'Copy',
  fork: 'Fork from here',
  rollback: 'Roll back to here',
}

export const MESSAGE_ACTION_ICONS: Record<MessageMenuAction, unknown> = {
  reply: Reply,
  copy: Copy,
  fork: GitFork,
  rollback: Undo2,
}
