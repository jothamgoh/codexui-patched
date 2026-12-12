import type { UiServerRequest } from '../../../types/codex'

/** Requests that ask Jo for an OK: to run a command, edit files, or use more permissions. */
export const APPROVAL_METHODS: ReadonlySet<string> = new Set([
  'item/commandExecution/requestApproval',
  'item/fileChange/requestApproval',
  'item/permissions/requestApproval',
])

/** A chat's question, with options to tap or a field to fill. */
export const QUESTION_METHOD = 'item/tool/requestUserInput'

export function isApprovalRequest(request: Pick<UiServerRequest, 'method'>): boolean {
  return APPROVAL_METHODS.has(request.method)
}

/** Where a chat's waiting requests show: pinned above the reply bar, or at the end of the feed. */
export type RequestPlaces = { pinned: UiServerRequest[]; feed: UiServerRequest[] }

/**
 * A started task's chat pins what it waits on above its reply bar, as Duet does, beside the task's
 * open decision: each approval and question, oldest first, to answer in place. Anything else a chat
 * may ask (a tool call, a request this page doesn't know) stays at the end of the feed, as every
 * request does in other chats (`pin` false).
 */
export function placeRequests(requests: readonly UiServerRequest[], pin: boolean): RequestPlaces {
  if (!pin) return { pinned: [], feed: [...requests] }
  const pinned: UiServerRequest[] = []
  const feed: UiServerRequest[] = []
  for (const request of requests) (isApprovalRequest(request) || request.method === QUESTION_METHOD ? pinned : feed).push(request)
  // Stable: requests that came at the same time keep the server's order.
  pinned.sort((left, right) => (Date.parse(left.receivedAtIso) || 0) - (Date.parse(right.receivedAtIso) || 0))
  return { pinned, feed }
}
