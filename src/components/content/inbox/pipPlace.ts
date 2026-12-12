import { shallowRef } from 'vue'

/**
 * Where a phone shows the floating ask card (ChatPip.vue): a place App keeps at the top of the
 * reply bar's stack while a chat, a channel, a task or the new-chat screen shows, so the card sits
 * between the feed and the reply bar instead of over the feed's text. Null elsewhere, and on wider
 * screens, where the card floats as before.
 */
export const pipPlace = shallowRef<HTMLElement | null>(null)
