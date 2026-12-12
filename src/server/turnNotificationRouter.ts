import {
  CodexThreadAudienceTracker,
  loadInternalSubagentThreadIds,
  readCodexNotificationThreadId,
  resolveCodexThreadAudience,
  type CodexThreadAudience,
} from '../utils/codexThreadSource.js'
import type { ProjectBoardSnapshot } from '../types/projectBoards'
import {
  isProjectBoardNotification,
  projectBoardNativeRequestNotification,
  projectBoardNotificationCopy,
  projectBoardNotificationDeepLink,
  type ProjectBoardNotification,
} from '../utils/projectBoardNotifications'
import { collectProjectBoardNotifications, projectBoardThreadIds } from './projectBoardNotificationEvents.js'
import { readInputRequestNotification, type InputRequestNotification } from '../utils/inputRequestNotifications'
import { readTurnContinuation, type TurnContinuation } from '../utils/turnContinuation'
import { CLAUDE_SIGN_IN_EXPIRED_METHOD, claudeSignInExpiredPush, type ClaudeSignInExpired } from './claudeSignInAlert.js'
import { INBOX_ALERT_METHOD, inboxCardPush, inboxCardSummaryLine, inboxCardWaitsOutQuietHours } from './inboxAlert.js'
import type { InboxItem } from '../types/inbox'
import type { HeldPush } from './notificationDigests.js'
import type { CustomNotification, RecordedTurn, RecordOptions } from './webPushTurnNotifier.js'

type BridgeNotification = {
  method: string
  params: unknown
  atIso: string
}

type NotificationBridge = {
  listThreads: (params: Record<string, unknown>) => Promise<unknown>
  readThread: (threadId: string) => Promise<unknown>
  subscribeNotifications: (listener: (notification: BridgeNotification) => void) => () => void
  readProjectBoards?: () => Promise<ProjectBoardSnapshot>
  takeProjectBoardRecoveryBaseline?: () => Promise<ProjectBoardSnapshot> | null
  publishLocalNotification?: (method: string, params: unknown) => void
  listPendingServerRequests?: () => Array<{ id: number; method: string; params: unknown; receivedAtIso?: string }>
}

type TurnNotificationSink = {
  handleNotification: (notification: BridgeNotification) => void
  handleProjectBoardNotification?: (event: ProjectBoardNotification) => void | Promise<unknown>
  handleInputRequest?: (event: InputRequestNotification, threadTitle: string) => void | Promise<unknown>
}

type TelegramNotificationSink = TurnNotificationSink & {
  /** Sends a line and a link, as chat alerts go, while Telegram alerts are on. */
  sendScheduledMessage?: (text: string, path: string) => Promise<unknown>
}

type WebPushNotificationSink = Omit<TurnNotificationSink, 'handleNotification' | 'handleProjectBoardNotification'> & {
  /** With `silent`, records without alerting; returns what it recorded, if anything. */
  handleNotification: (notification: BridgeNotification, options?: RecordOptions) => RecordedTurn | null | void
  handleProjectBoardNotification?: (event: ProjectBoardNotification, options?: RecordOptions) => void | Promise<unknown>
  removeThreadHistory: (threadIds: Iterable<string>) => Promise<void>
  resolveProjectBoardQuestions?: (questionIds: string[], atIso: string) => Promise<void>
  syncProjectBoardNativeRequests?: (pendingEventIds: string[], atIso: string) => Promise<void>
  sendCustomNotification?: (notification: CustomNotification) => Promise<unknown>
  /** Alerts every device the way it takes chat alerts, without an inbox entry. */
  sendScheduledNotification?: (notification: CustomNotification) => Promise<unknown>
}

/** Quiet hours as notificationScheduler.ts runs them. */
type QuietHours = {
  isQuiet: () => boolean
  hold: (push: HeldPush) => void
}

export type TurnNotificationRouter = {
  dispose: () => void
}

type TurnNotificationRouterOptions = {
  bridge: NotificationBridge
  telegramTurnNotifier: TelegramNotificationSink
  webPushTurnNotifier: WebPushNotificationSink
  /**
   * While quiet, finished chats, board updates, alerts and new idea cards go to the inbox without a
   * push and wait for one summary; questions, approvals, and decision and review cards still alert.
   */
  quietHours?: QuietHours
  threadLookupTimeoutMs?: number
  backfillRequestTimeoutMs?: number
  /** How long a held completion waits for its chat to start the next reply before it alerts anyway. */
  continuationSettleMs?: number
}

/** A completion whose chat said it would carry on, waiting for that to happen. */
type HeldCompletion = {
  notification: BridgeNotification
  continuation: TurnContinuation
  timer: ReturnType<typeof setTimeout> | null
}

const DEFAULT_THREAD_LOOKUP_TIMEOUT_MS = 4_000
const DEFAULT_BACKFILL_REQUEST_TIMEOUT_MS = 5_000
const DEFAULT_CONTINUATION_SETTLE_MS = 30_000
const MAX_REMEMBERED_INPUT_REQUESTS = 200
const MAX_REMEMBERED_REPLIES = 200
const MAX_REMEMBERED_REPLY_LENGTH = 2_000
/** Board events that ask something; like approvals and questions, they alert during quiet hours. */
const BOARD_KINDS_THAT_ASK: ReadonlySet<ProjectBoardNotification['kind']> = new Set(['question', 'native_request'])

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function firstText(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | null = null
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => reject(new Error(`${label} timed out`)), timeoutMs)
    timeout.unref?.()
  })

  try {
    return await Promise.race([promise, timeoutPromise])
  } finally {
    if (timeout) clearTimeout(timeout)
  }
}

export function createTurnNotificationRouter(
  options: TurnNotificationRouterOptions,
): TurnNotificationRouter {
  const tracker = new CodexThreadAudienceTracker()
  const pendingAudienceLookups = new Map<string, Promise<CodexThreadAudience>>()
  const threadLookupTimeoutMs = options.threadLookupTimeoutMs ?? DEFAULT_THREAD_LOOKUP_TIMEOUT_MS
  const backfillRequestTimeoutMs = options.backfillRequestTimeoutMs ?? DEFAULT_BACKFILL_REQUEST_TIMEOUT_MS
  const continuationSettleMs = options.continuationSettleMs ?? DEFAULT_CONTINUATION_SETTLE_MS
  const heldCompletions = new Map<string, HeldCompletion>()
  const turnStartCounts = new Map<string, number>()
  const threadsWithBackgroundWork = new Set<string>()
  /** Each chat's latest streamed reply, for completions that arrive without reply text. */
  const lastReplyByThreadId = new Map<string, string>()
  let disposed = false
  let boardSnapshot: ProjectBoardSnapshot | null = null
  let boardThreadIds = new Set<string>()
  let boardDeliveryQueue = Promise.resolve()
  const nativeRequestEvents = new Map<number, ProjectBoardNotification>()
  const notifiedInputRequestIds = new Set<string>()

  const removeInternalHistory = (threadIds: Iterable<string>): void => {
    void options.webPushTurnNotifier.removeThreadHistory(threadIds).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      console.warn(`[web-push] Could not remove subagent notification history: ${message}`)
    })
  }

  const resolveAudience = (threadId: string): Promise<CodexThreadAudience> => {
    const knownAudience = tracker.getAudience(threadId)
    if (knownAudience !== 'unknown') return Promise.resolve(knownAudience)

    const pending = pendingAudienceLookups.get(threadId)
    if (pending) return pending

    const lookup = withTimeout(
      resolveCodexThreadAudience(threadId, tracker, options.bridge.readThread),
      threadLookupTimeoutMs,
      `thread source lookup for ${threadId}`,
    ).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      console.warn(`[notifications] Could not classify thread ${threadId}: ${message}`)
      return 'unknown' as const
    }).finally(() => {
      pendingAudienceLookups.delete(threadId)
    })
    pendingAudienceLookups.set(threadId, lookup)
    return lookup
  }

  const quietNow = (): boolean => options.quietHours?.isQuiet() === true

  const deliverBoardEvent = (event: ProjectBoardNotification): void => {
    boardDeliveryQueue = boardDeliveryQueue.then(async () => {
      if (disposed) return
      const held = !event.quiet && !BOARD_KINDS_THAT_ASK.has(event.kind) && quietNow()
      // The existing push history is also the durable inbox and dedupe source.
      const recorded = await options.webPushTurnNotifier.handleProjectBoardNotification?.(event, { silent: held })
      if (recorded === false) return
      options.bridge.publishLocalNotification?.('codexui/projectBoards/notification', event)
      if (held) {
        options.quietHours?.hold({
          id: event.id,
          kind: 'board',
          title: projectBoardNotificationCopy(event).title,
          url: `/${projectBoardNotificationDeepLink(event)}`,
          atIso: event.occurredAt,
        })
        return
      }
      if (!event.quiet) await options.telegramTurnNotifier.handleProjectBoardNotification?.(event)
    }).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      console.warn(`[project-boards] Could not deliver board notification: ${message}`)
    })
  }

  const observeNativeRequest = (request: unknown, atIso: string): void => {
    if (disposed || !boardSnapshot) return
    const event = projectBoardNativeRequestNotification(boardSnapshot, request, atIso)
    if (!event) return
    nativeRequestEvents.set(event.requestId!, event)
    deliverBoardEvent(event)
  }

  const readThreadTitle = async (threadId: string): Promise<string> => {
    try {
      const payload = asRecord(await withTimeout(options.bridge.readThread(threadId), threadLookupTimeoutMs, `thread title lookup for ${threadId}`))
      const thread = asRecord(payload?.thread)
      return firstText(thread?.name, thread?.title, thread?.preview)
    } catch {
      return ''
    }
  }

  const isPending = (event: InputRequestNotification): boolean => {
    const pending = options.bridge.listPendingServerRequests?.()
    return !pending || pending.some((request) => request.id === event.requestId && asRecord(request.params)?.threadId === event.threadId)
  }

  // Board chats alert through their board above; every other chat that waits
  // on the user alerts here, because its turn cannot complete until answered.
  const observeInputRequest = (request: unknown, atIso: string): void => {
    const event = readInputRequestNotification(request, atIso)
    if (disposed || !event || boardThreadIds.has(event.threadId) || notifiedInputRequestIds.has(event.id)) return
    notifiedInputRequestIds.add(event.id)
    if (notifiedInputRequestIds.size > MAX_REMEMBERED_INPUT_REQUESTS) {
      notifiedInputRequestIds.delete(notifiedInputRequestIds.values().next().value as string)
    }
    void readThreadTitle(event.threadId).then(async (threadTitle) => {
      // The user may have answered while the title loaded.
      if (disposed || !isPending(event)) return
      await options.telegramTurnNotifier.handleInputRequest?.(event, threadTitle)
      await options.webPushTurnNotifier.handleInputRequest?.(event, threadTitle)
    }).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      console.warn(`[notifications] Could not deliver an input request notification: ${message}`)
    })
  }

  const syncNativeRequestHistory = (atIso: string): void => {
    const pendingIds = [...nativeRequestEvents.values()].map((event) => event.id)
    boardDeliveryQueue = boardDeliveryQueue.then(async () => {
      if (disposed) return
      await options.webPushTurnNotifier.syncProjectBoardNativeRequests?.(pendingIds, atIso)
      options.bridge.publishLocalNotification?.('codexui/projectBoards/historyUpdated', {})
    }).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      console.warn(`[project-boards] Could not resolve Lead request notifications: ${message}`)
    })
  }

  const observeBoardSnapshot = (snapshot: ProjectBoardSnapshot): void => {
    if (disposed || (boardSnapshot && snapshot.version < boardSnapshot.version)) return
    if (boardSnapshot && snapshot.version === boardSnapshot.version) {
      // Pausing a runtime queue does not mutate the persisted board version.
      // Retain its current consent without replaying card/question outcomes.
      boardSnapshot = { ...boardSnapshot, queues: snapshot.queues }
      return
    }
    const events = boardSnapshot ? collectProjectBoardNotifications(boardSnapshot, snapshot) : []
    const openQuestionIds = new Set(snapshot.questions.filter((question) => question.status === 'open').map((question) => question.id))
    const resolvedQuestionIds = (boardSnapshot?.questions ?? [])
      .filter((question) => question.status === 'open' && !openQuestionIds.has(question.id))
      .map((question) => question.id)
    boardSnapshot = snapshot
    const nextBoardThreadIds = projectBoardThreadIds(snapshot)
    const addedThreadIds = [...nextBoardThreadIds].filter((id) => !boardThreadIds.has(id))
    boardThreadIds = nextBoardThreadIds
    if (addedThreadIds.length) removeInternalHistory(addedThreadIds)
    if (resolvedQuestionIds.length) {
      boardDeliveryQueue = boardDeliveryQueue.then(async () => {
        if (disposed) return
        await options.webPushTurnNotifier.resolveProjectBoardQuestions?.(resolvedQuestionIds, snapshot.updatedAtIso)
        options.bridge.publishLocalNotification?.('codexui/projectBoards/historyUpdated', {})
      }).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error)
        console.warn(`[project-boards] Could not resolve question notification: ${message}`)
      })
    }
    for (const event of events) deliverBoardEvent(event)
  }

  // The bridge captures this once, before recovery marks interrupted runs.
  // Later router instances use current state and cannot replay startup history.
  const recoveryBaseline = options.bridge.takeProjectBoardRecoveryBaseline?.()
  let boardSnapshotQueue = options.bridge.readProjectBoards
    ? (async () => {
      if (recoveryBaseline) {
        observeBoardSnapshot(await withTimeout(recoveryBaseline, backfillRequestTimeoutMs, 'project board recovery baseline'))
      }
      observeBoardSnapshot(await withTimeout(options.bridge.readProjectBoards!(), backfillRequestTimeoutMs, 'project board notification baseline'))
    })()
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error)
        console.warn(`[project-boards] Could not load notification baseline: ${message}`)
      })
    : Promise.resolve()

  const rememberReply = (notification: BridgeNotification): void => {
    const item = asRecord(asRecord(notification.params)?.item)
    const threadId = readCodexNotificationThreadId(notification)
    const text = typeof item?.text === 'string' ? item.text.trim() : ''
    if (item?.type !== 'agentMessage' || !threadId || !text) return
    lastReplyByThreadId.delete(threadId)
    lastReplyByThreadId.set(threadId, text.slice(0, MAX_REMEMBERED_REPLY_LENGTH))
    const oldest = lastReplyByThreadId.keys().next().value
    if (lastReplyByThreadId.size > MAX_REMEMBERED_REPLIES && oldest !== undefined) lastReplyByThreadId.delete(oldest)
  }

  /** Web push stores the chat's last reply as the outcome when the completion has no text. */
  const withLastReply = (notification: BridgeNotification): BridgeNotification => {
    const threadId = readCodexNotificationThreadId(notification)
    const lastReply = threadId ? lastReplyByThreadId.get(threadId) : undefined
    return lastReply ? { ...notification, params: { ...asRecord(notification.params), codexuiLastReply: lastReply } } : notification
  }

  const sendCompletion = (notification: BridgeNotification): void => {
    if (quietNow()) {
      // In the inbox now; the alert waits for the summary when quiet hours end.
      const recorded = options.webPushTurnNotifier.handleNotification(withLastReply(notification), { silent: true })
      if (recorded) {
        options.quietHours?.hold({
          id: recorded.id,
          kind: recorded.status === 'failed' ? 'failed' : 'finished',
          title: recorded.title,
          url: recorded.url,
          atIso: recorded.completedAt,
          threadId: recorded.threadId,
        })
      }
      return
    }
    options.telegramTurnNotifier.handleNotification(notification)
    options.webPushTurnNotifier.handleNotification(withLastReply(notification))
  }

  const dropHeldCompletion = (threadId: string): void => {
    const held = heldCompletions.get(threadId)
    if (held?.timer) clearTimeout(held.timer)
    heldCompletions.delete(threadId)
  }

  /** Alert for the held completion after `delayMs` unless the chat starts another reply first. */
  const settleHeldCompletion = (threadId: string, delayMs: number): void => {
    const held = heldCompletions.get(threadId)
    if (!held) return
    if (held.timer) clearTimeout(held.timer)
    held.timer = setTimeout(() => {
      if (disposed || heldCompletions.get(threadId) !== held) return
      heldCompletions.delete(threadId)
      sendCompletion(held.notification)
    }, delayMs)
    held.timer.unref?.()
  }

  const settleDelayMs = (continuation: TurnContinuation): number => {
    switch (continuation.reason) {
      case 'scheduledWakeup':
        return Math.max(0, Date.parse(continuation.resumesAt) - Date.now()) + 2 * continuationSettleMs
      case 'limitRetry':
        // The retry first waits up to 30 s for the exhausted process to exit.
        return 4 * continuationSettleMs
      default:
        return continuationSettleMs
    }
  }

  const holdCompletion = (threadId: string, notification: BridgeNotification, continuation: TurnContinuation): void => {
    heldCompletions.set(threadId, { notification, continuation, timer: null })
    // Running background work starts the wait when it ends.
    if (continuation.reason === 'backgroundWork' && threadsWithBackgroundWork.has(threadId)) return
    settleHeldCompletion(threadId, settleDelayMs(continuation))
  }

  const deliverCompletion = async (notification: BridgeNotification, turnStartsBefore: number): Promise<void> => {
    const threadId = readCodexNotificationThreadId(notification)
    if (!threadId) return
    await boardSnapshotQueue
    if (disposed || boardThreadIds.has(threadId)) return

    const resolvedAudience = await resolveAudience(threadId)
    const audience = resolvedAudience === 'unknown'
      ? tracker.getAudience(threadId)
      : resolvedAudience
    if (disposed) return
    if (boardThreadIds.has(threadId)) return
    if (audience === 'internalSubagent') {
      removeInternalHistory([threadId])
      return
    }

    // A reply that started while this one was looked up owns any held completion and alerts for itself.
    const superseded = (turnStartCounts.get(threadId) ?? 0) !== turnStartsBefore
    if (!superseded) dropHeldCompletion(threadId)
    const continuation = readTurnContinuation(notification.params)
    if (continuation) {
      if (!superseded) holdCompletion(threadId, notification, continuation)
      return
    }
    // Fail open after a bounded lookup so an app-server hiccup cannot swallow a
    // legitimate top-level completion indefinitely.
    sendCompletion(notification)
  }

  const unsubscribe = options.bridge.subscribeNotifications((notification) => {
    if (notification.method === 'server/request') {
      const atIso = notification.atIso || new Date().toISOString()
      boardSnapshotQueue = boardSnapshotQueue.then(() => {
        observeNativeRequest(notification.params, atIso)
        observeInputRequest(notification.params, atIso)
      })
      return
    }
    if (notification.method === 'server/request/resolved') {
      const request = notification.params as { id?: unknown; threadId?: unknown }
      boardSnapshotQueue = boardSnapshotQueue.then(() => {
        if (!Number.isInteger(request?.id)) return
        const event = nativeRequestEvents.get(Number(request.id))
        if (!event || (request.threadId && event.threadId !== request.threadId)) return
        nativeRequestEvents.delete(Number(request.id))
        syncNativeRequestHistory(notification.atIso || new Date().toISOString())
      })
      return
    }
    if (notification.method === CLAUDE_SIGN_IN_EXPIRED_METHOD) {
      const push = claudeSignInExpiredPush(notification.params as ClaudeSignInExpired)
      if (push && quietNow()) {
        options.quietHours?.hold({ id: push.tag, kind: 'alert', title: push.title, url: push.url, atIso: notification.atIso || new Date().toISOString() })
      } else if (push) {
        void options.webPushTurnNotifier.sendCustomNotification?.(push).catch((error: unknown) => {
          console.warn('[web-push] Failed to send the Claude sign-in alert:', error instanceof Error ? error.message : error)
        })
      }
      return
    }
    if (notification.method === INBOX_ALERT_METHOD) {
      // The inbox service already chose which new cards alert; see shouldAlertInboxItem.
      const { item } = notification.params as { item: InboxItem }
      const push = inboxCardPush(item)
      if (quietNow() && inboxCardWaitsOutQuietHours(item)) {
        options.quietHours?.hold({ id: push.tag, kind: 'alert', title: inboxCardSummaryLine(item), url: push.url, atIso: notification.atIso || new Date().toISOString() })
        return
      }
      const warn = (channel: string) => (error: unknown) => {
        console.warn(`[${channel}] Failed to send an inbox card alert:`, error instanceof Error ? error.message : error)
      }
      void options.webPushTurnNotifier.sendScheduledNotification?.(push).catch(warn('web-push'))
      // Like questions, the message names the chat and leaves the card itself in the app.
      void options.telegramTurnNotifier.sendScheduledMessage?.(push.title, push.url).catch(warn('telegram'))
      return
    }
    if (notification.method === 'codexui/projectBoards/batchCompleted') {
      const event = notification.params
      if (isProjectBoardNotification(event) && event.kind === 'batch_completed') {
        boardSnapshotQueue = boardSnapshotQueue.then(() => {
          if (boardSnapshot?.boards.some((board) => board.id === event.boardId)) deliverBoardEvent(event)
        })
      }
      return
    }
    if (notification.method === 'codexui/projectBoards/updated') {
      const snapshot = notification.params as ProjectBoardSnapshot
      if (Array.isArray(snapshot?.cards) && Array.isArray(snapshot?.runs) && Array.isArray(snapshot?.questions)) {
        boardSnapshotQueue = boardSnapshotQueue.then(() => observeBoardSnapshot(snapshot))
      }
      return
    }
    if (notification.method === 'item/completed') rememberReply(notification)
    const observedAudience = tracker.observeNotification(notification)
    const observedThreadId = readCodexNotificationThreadId(notification)
    if (observedAudience === 'internalSubagent' && observedThreadId) {
      removeInternalHistory([observedThreadId])
    }
    if (notification.method === 'turn/started' && observedThreadId) {
      turnStartCounts.set(observedThreadId, (turnStartCounts.get(observedThreadId) ?? 0) + 1)
      dropHeldCompletion(observedThreadId)
      return
    }
    if (notification.method === 'thread/backgroundTasks/updated' && observedThreadId) {
      const tasks = asRecord(notification.params)?.tasks
      if (Array.isArray(tasks) && tasks.length > 0) {
        threadsWithBackgroundWork.add(observedThreadId)
      } else {
        threadsWithBackgroundWork.delete(observedThreadId)
        if (heldCompletions.get(observedThreadId)?.continuation.reason === 'backgroundWork') {
          settleHeldCompletion(observedThreadId, continuationSettleMs)
        }
      }
      return
    }
    if (notification.method !== 'turn/completed') return

    const turnStartsBefore = observedThreadId ? turnStartCounts.get(observedThreadId) ?? 0 : 0
    void deliverCompletion(notification, turnStartsBefore).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      console.warn(`[notifications] Could not route turn completion: ${message}`)
    })
  })

  if (options.bridge.listPendingServerRequests) {
    boardSnapshotQueue = boardSnapshotQueue.then(() => {
      const atIso = new Date().toISOString()
      for (const request of options.bridge.listPendingServerRequests!()) observeNativeRequest(request, request.receivedAtIso || atIso)
      syncNativeRequestHistory(atIso)
    })
  }

  void loadInternalSubagentThreadIds((params) => withTimeout(
    options.bridge.listThreads(params),
    backfillRequestTimeoutMs,
    'subagent thread backfill request',
  )).then((threadIds) => {
    if (disposed) return
    tracker.addInternalThreadIds(threadIds)
    removeInternalHistory(threadIds)
  }).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    console.warn(`[notifications] Could not backfill subagent thread metadata: ${message}`)
  })

  return {
    dispose: () => {
      disposed = true
      for (const threadId of [...heldCompletions.keys()]) dropHeldCompletion(threadId)
      unsubscribe()
    },
  }
}
