export type RpcEnvelope<T> = {
  result: T
}

export type ReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra'

export type RpcMethodCatalog = {
  data: string[]
}

export type ThreadListResult = {
  data: ThreadSummary[]
  nextCursor?: string | null
}

export type ThreadSummary = {
  id: string
  preview: string
  title?: string
  name?: string
  cwd: string
  updatedAt: number
  createdAt: number
  source?: unknown
}

export type ThreadReadResult = {
  thread: ThreadDetail
}

export type ThreadDetail = {
  id: string
  cwd: string
  preview: string
  turns: ThreadTurn[]
  updatedAt: number
  createdAt: number
}

export type ThreadTurn = {
  id: string
  status: string
  items: ThreadItem[]
}

export type ThreadItem = {
  id: string
  type: string
  text?: string
  content?: unknown
  summary?: string[]
}

export type UserInput = {
  type: string
  text?: string
  path?: string
  url?: string
}

export type UiThreadSource = {
  isInternalSubagent?: boolean
  parentThreadId?: string | null
}

export type UiThread = UiThreadSource & {
  id: string
  title: string
  projectName: string
  cwd: string
  hasWorktree: boolean
  createdAtIso: string
  updatedAtIso: string
  preview: string
  runtimeStatus?: 'active' | 'idle' | 'notLoaded' | 'systemError'
  unread: boolean
  inProgress: boolean
  /** Claude work still running after the reply ended. Shown as running, never as an active turn. */
  hasBackgroundTasks?: boolean
  /** A Claude chat stopped at a usage limit, which goes on by itself once usage is back. */
  needsLimitContinuation?: boolean
  /** An OpenCode chat's spend so far, in US dollars; 0 on a free model. Not set for Codex or Claude. */
  costUsd?: number
}

export type CommandExecutionData = {
  command: string
  /** What the command does, in Claude's words (the Bash tool's description). */
  description?: string
  cwd: string | null
  status: 'inProgress' | 'completed' | 'failed' | 'declined' | 'interrupted'
  aggregatedOutput: string
  exitCode: number | null
}

export type ToolCallData = {
  kind: 'mcp' | 'collab' | 'web'
  label: string
  detail: string
  status: 'inProgress' | 'completed' | 'failed'
  progress: string
  description?: string
  statusLabel?: string
  tone?: 'neutral' | 'warning' | 'error'
}

export type SubAgentActivityData = {
  threadId: string | null
  name: string
  status: 'active' | 'updated' | 'interrupted' | 'completed' | 'unknown'
  statusLabel: string
  task: string | null
}

/** Questions Claude asked in a chat and what the user answered, kept in the transcript. */
export type AskedQuestionsData = {
  status: 'waiting' | 'answered' | 'unanswered'
  questions: Array<{ header: string; question: string; answer: string }>
}

export type McpAppResultData = {
  server: string
  tool: string
  appName: string
  resourceUri: string
  toolInput: unknown
  structuredContent: unknown
  resultMeta: unknown
}

export type ThreadGoalStatus = 'active' | 'paused' | 'blocked' | 'usageLimited' | 'budgetLimited' | 'complete'

export type UiThreadGoal = {
  threadId: string
  objective: string
  status: ThreadGoalStatus
  tokenBudget: number | null
  tokensUsed: number
  timeUsedSeconds: number
  createdAt: number
  updatedAt: number
}

export type UiTokenUsageBreakdown = {
  totalTokens: number
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  reasoningOutputTokens: number
}

export type UiThreadTokenUsage = {
  threadId: string
  turnId: string
  total: UiTokenUsageBreakdown
  last: UiTokenUsageBreakdown
  modelContextWindow: number | null
}

export type UiFileAttachment = { label: string; path: string }

export type UiThreadReference = {
  id: string
  name: string
  path: string
}

export type ResponseTextAnnotation = {
  id: string
  text: string
  annotation?: string
  sourceMessageId?: string
}

export type ReviewChangeKind = 'add' | 'delete' | 'update'

export type ReviewPatchChange = {
  path: string
  kind: ReviewChangeKind
  movePath?: string
  diff: string
}

export type ReviewPatchBatch = {
  id: string
  cwd: string
  fingerprint: string
  byteLength: number
  patch?: string
}

export type ReviewDiffLineKind = 'context' | 'added' | 'removed' | 'meta'

export type ReviewDiffLine = {
  id: string
  kind: ReviewDiffLineKind
  marker: ' ' | '+' | '-' | ''
  text: string
  oldLine: number | null
  newLine: number | null
}

export type ReviewDiffFile = {
  path: string
  previousPath?: string
  kind: ReviewChangeKind
  additions: number
  deletions: number
  lines: ReviewDiffLine[]
  totalLines: number
  isTruncated: boolean
}

export type ReviewChangesData = {
  files: ReviewDiffFile[]
  fileCount: number
  changeCount: number
  filesTruncated: boolean
  additions: number
  deletions: number
  patchBatches: ReviewPatchBatch[]
  actionUnavailableReason?: string
}

export type GitWorkspaceReviewSource = 'uncommitted' | 'unstaged' | 'staged' | 'branch'

export type GitWorkspaceBranch = {
  name: string
  ref: string
  current: boolean
  upstream?: string
}

export type GitWorkspaceBaseBranch = {
  name: string
  ref: string
  remote: boolean
}

export type GitWorkspaceCounts = {
  total: number
  staged: number
  unstaged: number
  untracked: number
  conflicted: number
}

export type GitWorkspaceStatus = {
  cwd: string
  root: string
  currentBranch: string | null
  detachedHead: string | null
  branches: GitWorkspaceBranch[]
  baseBranches: GitWorkspaceBaseBranch[]
  defaultBaseBranch: string | null
  branchesTruncated: boolean
  counts: GitWorkspaceCounts
  countsTruncated: boolean
  isDirty: boolean
}

export type GitWorkspaceReview = {
  source: GitWorkspaceReviewSource
  baseBranch?: GitWorkspaceBaseBranch
  changes: ReviewChangesData | null
  omittedUntrackedFiles: number
  untrackedFilesTruncated: boolean
}

export type GitWorkspaceSwitchErrorCode =
  | 'branch_not_found'
  | 'local_changes'
  | 'conflicts'
  | 'branch_in_use'
  | 'repository_operation_in_progress'
  | 'checkout_filters'
  | 'checkout_interrupted'
  | 'git_error'

export type GitWorkspaceSwitchResult = {
  status: 'success' | 'blocked' | 'failed'
  branch: string
  previousBranch: string | null
  currentBranch: string | null
  error?: string
  details?: {
    code: GitWorkspaceSwitchErrorCode
    paths?: string[]
  }
}

export type UiMessage = {
  id: string
  role: 'user' | 'assistant' | 'system'
  text: string
  images?: string[]
  fileAttachments?: UiFileAttachment[]
  threadReferences?: UiThreadReference[]
  responseAnnotations?: ResponseTextAnnotation[]
  orderKey?: string
  messageType?: string
  phase?: 'commentary' | 'final_answer'
  asyncQuestions?: Array<{ id: string; title: string; options: string[] }>
  rawPayload?: string
  isUnhandled?: boolean
  commandExecution?: CommandExecutionData
  toolCall?: ToolCallData
  subAgentActivity?: SubAgentActivityData
  askedQuestions?: AskedQuestionsData
  mcpApp?: McpAppResultData
  reviewChanges?: ReviewChangesData
  turnId?: string
  turnIndex?: number
  /** When this message's turn started and ended (ms since epoch), as the chat history records it. */
  turnStartedAtMs?: number
  turnCompletedAtMs?: number
  /** When a tool call started and returned (ms since epoch), where the chat's history records it: Claude chats do. */
  startedAtMs?: number
  completedAtMs?: number
  /** A Claude plan tool call (TodoWrite, TaskCreate, TaskUpdate). */
  planUpdate?: UiPlanUpdate
  /** A call of the to-do tool chats use for Jo's to-dos. */
  todoTool?: UiTodoToolCall
  /** A call of the inbox_post tool: the chat put a card in Jo's inbox, or closed one it put there. */
  inboxPost?: UiInboxPostCall
}

export type UiPlanStepStatus = 'pending' | 'inProgress' | 'completed'

export type UiPlanStep = {
  text: string
  /** How the step reads while it runs ("Running the tests"). */
  activeText?: string
  status: UiPlanStepStatus
}

/** TodoWrite replaces the whole list; TaskCreate adds a task; TaskUpdate changes or deletes one. */
export type UiPlanUpdate =
  | { kind: 'replace'; steps: UiPlanStep[] }
  | { kind: 'create'; taskId: string; step: UiPlanStep }
  | { kind: 'update'; taskId: string; status?: UiPlanStepStatus | 'deleted'; text?: string; activeText?: string }

export type UiTodoToolCall = {
  /** add, start, message, list, complete, reopen, update or delete. */
  action: string
  text: string
  /** The note the call gave: for a suggested task, why it matters and what the chat will do. */
  note: string
  dueAtIso: string | null
  todoId: string
  status: 'inProgress' | 'completed' | 'failed'
  /** Open to-dos a list call reported, when its result says. */
  count: number | null
  /** What the tool answered, or why it failed. */
  resultText: string
  /** add: the to-do is the user's own (userDoes), not a chat's idea. */
  userDoes?: boolean
  /** add: queued for the chat that added it, which starts it itself. */
  queued?: boolean
  /** add: an open task had the same words already, so nothing was added. */
  duplicate?: boolean
  /** How many steps the call gave: on the user's own to-do, the items of their checklist. */
  stepCount?: number
  /**
   * On the row that stands for every task one reply added (this call's first): those adds, in
   * order, which the conversation shows as one compact line with one Undo (workLog's withToolRows).
   */
  added?: UiTodoToolCall[]
}

export type UiInboxPostCall = {
  /** post: the chat put a card on Jo's Tasks list; close: it closed a card it posted, saying why. */
  action: 'post' | 'close'
  /**
   * A post's card, as the tool's answer names it ("ibx_3f9a…"), '' while it runs or when it failed;
   * the card a close names, '' when it failed.
   */
  cardId: string
  /** decision, review or fyi, as the chat asked; '' when it did not say. */
  kind: string
  title: string
  status: 'inProgress' | 'completed' | 'failed'
  /** What the tool answered, or why it failed. */
  resultText: string
}

export type UiServerRequest = {
  id: number
  method: string
  threadId: string
  turnId: string
  itemId: string
  receivedAtIso: string
  params: unknown
  replyState?: 'sending' | 'failed'
  replyError?: string
}

export type UiServerRequestReply = {
  id: number
  result?: unknown
  error?: {
    code?: number
    message: string
  }
}

export type UiLiveOverlay = {
  activityLabel: string
  activityDetails: string[]
  reasoningText: string
  errorText: string
  /** The reply has finished and only Claude background work is still running. */
  background?: boolean
}

export type UiProjectGroup = {
  projectName: string
  threads: UiThread[]
}

export type ThreadScrollState = {
  scrollTop: number
  isAtBottom: boolean
  scrollRatio?: number
}

export type ChatMessage = {
  id: string
  role: string
  text: string
  createdAt: string | null
}

export type ChatThread = {
  id: string
  title: string
  projectName: string
  updatedAt: string | null
  messages: ChatMessage[]
}
