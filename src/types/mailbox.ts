/**
 * Getting a message part to its chat: the user's inbox answers ([Inbox]) and notes about the
 * tasks a chat follows ([Task]) wait while the chat is replying, then go out together.
 */
export type MailDelivery =
  /** Held until the chat finishes its current reply, or retried after an error. */
  | { state: 'waiting'; attempts: number; lastError: string }
  | { state: 'delivered'; deliveredAtIso: string }
  /** Sent and refused too many times; it stays unsent. */
  | { state: 'failed'; attempts: number; lastError: string }

export type WaitingMailDelivery = Extract<MailDelivery, { state: 'waiting' }>
