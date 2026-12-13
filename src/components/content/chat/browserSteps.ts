import type { UiMessage } from '../../../types/codex'
import { describeFinishedActivity } from '../../../api/toolCallPresentation'

/**
 * Browser and computer-use tool calls as Duet words them: a chat that drives Chrome (Claude in
 * Chrome, agent-browser, Playwright, the desktop app's browser) "Used the browser", one that drives
 * the Mac's apps (cua_repl, computer use) "Used the computer", and each call says what it did in
 * plain words ("Opened trip.com", "Read the page", "Checked the pairing screen") instead of the
 * tool's name ("Navigate · claude-in-chrome", "Js · cua repl").
 */

export type BrowserStepKind = 'browser' | 'computer'

export type BrowserStep = {
  kind: BrowserStepKind
  /** What the call did, or is doing while it runs. */
  done: string
  running: string
  /** The site a call opened, for the group's sites: "trip.com". */
  site: string
}

const COMPUTER_SERVERS = new Set(['cua-repl', 'computer-use', 'unified-computer-use', 'computer'])
const BROWSER_SERVERS = new Set(['claude-in-chrome', 'agent-browser', 'playwright', 'chrome-devtools', 'claude-browser', 'browser', 'puppeteer', 'browserbase'])

type Action = { done: string; running: string }
const act = (done: string, running: string): Action => ({ done, running })

const PAGE_ACTIONS: Record<string, Action> = {
  navigate_back: act('Went back a page', 'Going back a page'),
  go_back: act('Went back a page', 'Going back a page'),
  read_page: act('Read the page', 'Reading a page'),
  get_page_text: act('Read the page', 'Reading a page'),
  snapshot: act('Read the page', 'Reading a page'),
  get_text: act('Read the page', 'Reading a page'),
  take_screenshot: act('Took a screenshot', 'Taking a screenshot'),
  screenshot: act('Took a screenshot', 'Taking a screenshot'),
  click: act('Clicked on the page', 'Clicking on the page'),
  hover: act('Pointed at the page', 'Pointing at the page'),
  type: act('Typed on the page', 'Typing on the page'),
  press_key: act('Pressed a key', 'Pressing a key'),
  form_input: act('Filled in a form', 'Filling in a form'),
  fill_form: act('Filled in a form', 'Filling in a form'),
  select_option: act('Picked an option', 'Picking an option'),
  drag: act('Dragged on the page', 'Dragging on the page'),
  drop: act('Dropped on the page', 'Dropping on the page'),
  file_upload: act('Uploaded a file', 'Uploading a file'),
  upload_image: act('Uploaded a picture', 'Uploading a picture'),
  handle_dialog: act('Answered a pop-up', 'Answering a pop-up'),
  wait_for: act('Waited for the page', 'Waiting for the page'),
  javascript_tool: act('Ran a script on the page', 'Running a script on the page'),
  evaluate: act('Ran a script on the page', 'Running a script on the page'),
  run_code_unsafe: act('Ran a script on the page', 'Running a script on the page'),
  console_messages: act('Read the page’s console', 'Reading the page’s console'),
  read_console_messages: act('Read the page’s console', 'Reading the page’s console'),
  network_requests: act('Checked the page’s requests', 'Checking the page’s requests'),
  network_request: act('Checked the page’s requests', 'Checking the page’s requests'),
  read_network_requests: act('Checked the page’s requests', 'Checking the page’s requests'),
  tabs: act('Checked the open tabs', 'Checking the open tabs'),
  tabs_context: act('Checked the open tabs', 'Checking the open tabs'),
  tabs_context_mcp: act('Checked the open tabs', 'Checking the open tabs'),
  tabs_create: act('Opened a tab', 'Opening a tab'),
  tabs_create_mcp: act('Opened a tab', 'Opening a tab'),
  resize: act('Resized the window', 'Resizing the window'),
  resize_window: act('Resized the window', 'Resizing the window'),
  emulate_media: act('Changed the page’s look', 'Changing the page’s look'),
  gif_creator: act('Recorded the screen', 'Recording the screen'),
  close: act('Closed the browser', 'Closing the browser'),
  find: act('Looked for something on the page', 'Looking for something on the page'),
  update_plan: act('Updated its plan', 'Updating its plan'),
  shortcuts_execute: act('Ran a shortcut', 'Running a shortcut'),
  shortcuts_list: act('Checked the shortcuts', 'Checking the shortcuts'),
}

const COMPUTER_ACTIONS: Record<string, Action> = {
  screenshot: act('Took a screenshot', 'Taking a screenshot'),
  zoom: act('Took a closer look', 'Taking a closer look'),
  left_click: act('Clicked on the page', 'Clicking on the page'),
  right_click: act('Clicked on the page', 'Clicking on the page'),
  double_click: act('Clicked on the page', 'Clicking on the page'),
  triple_click: act('Clicked on the page', 'Clicking on the page'),
  middle_click: act('Clicked on the page', 'Clicking on the page'),
  left_click_drag: act('Dragged on the page', 'Dragging on the page'),
  type: act('Typed on the page', 'Typing on the page'),
  key: act('Pressed a key', 'Pressing a key'),
  scroll: act('Scrolled the page', 'Scrolling the page'),
  scroll_to: act('Scrolled the page', 'Scrolling the page'),
  hover: act('Pointed at the page', 'Pointing at the page'),
  wait: act('Waited for the page', 'Waiting for the page'),
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function slug(value: string): string {
  return value.trim().toLowerCase().replace(/[\s_]+/gu, '-')
}

/** "trip.com" for https://www.trip.com/…; '' for anything that is not a web address. */
export function siteOfUrl(value: string): string {
  try {
    const url = new URL(value.trim())
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.hostname.replace(/^www\./iu, '') : ''
  } catch {
    return ''
  }
}

/** The MCP call a message records: its server, tool and arguments, from the item it came from. */
/** An MCP tool call as the message carries it: its server (as a slug), its tool and its arguments; null for anything else. */
export function mcpCall(message: UiMessage): { server: string; tool: string; args: Record<string, unknown> } | null {
  if (message.toolCall?.kind !== 'mcp' || !message.rawPayload) return null
  let item: Record<string, unknown> | null
  try {
    item = asRecord(JSON.parse(message.rawPayload))
  } catch {
    return null
  }
  if (!item) return null
  return { server: slug(text(item.server)), tool: text(item.tool).toLowerCase(), args: asRecord(item.arguments) ?? {} }
}

function quoted(value: string, limit = 40): string {
  const flat = value.replace(/\s+/gu, ' ').trim()
  return flat.length > limit ? `“${flat.slice(0, limit - 1)}…”` : `“${flat}”`
}

function pageAction(tool: string, args: Record<string, unknown>): { action: Action; site: string } {
  // agent-browser and Playwright name tools browser_<action>; the desktop app's browser nests a prefix.
  const name = tool.replace(/^(?:claude_browser__|browser_)/u, '')
  if (name === 'navigate' || name === 'goto' || name === 'open' || name === 'new_page') {
    const url = text(args.url)
    const site = siteOfUrl(url)
    if (url === 'back') return { action: PAGE_ACTIONS.navigate_back!, site: '' }
    return { action: site ? act(`Opened ${site}`, `Opening ${site}`) : act('Opened a page', 'Opening a page'), site }
  }
  if (name === 'computer') {
    const action = text(args.action).toLowerCase()
    return { action: COMPUTER_ACTIONS[action] ?? act('Used the page', 'Using the page'), site: '' }
  }
  if (name === 'find') {
    const query = text(args.query) || text(args.text)
    return { action: query ? act(`Looked for ${quoted(query)}`, `Looking for ${quoted(query)}`) : PAGE_ACTIONS.find!, site: '' }
  }
  return { action: PAGE_ACTIONS[name] ?? act('Used the browser', 'Using the browser'), site: '' }
}

/** What a browser or computer-use call did, or null for any other message. */
export function browserStep(message: UiMessage): BrowserStep | null {
  const call = mcpCall(message)
  if (!call) return null
  if (COMPUTER_SERVERS.has(call.server)) {
    // cua_repl gives each call a title as it happens: "Checking the pairing screen".
    const title = text(call.args.title)
    return title
      ? { kind: 'computer', done: describeFinishedActivity(title), running: title, site: '' }
      : { kind: 'computer', done: 'Used the computer', running: 'Using the computer', site: '' }
  }
  const remoteBrowser = call.server === 'remote-devices' && call.tool.startsWith('claude_browser__')
  if (!BROWSER_SERVERS.has(call.server) && !remoteBrowser) return null
  const { action, site } = pageAction(call.tool, call.args)
  return { kind: 'browser', done: action.done, running: action.running, site }
}

/** "3 mins", "1 min", "40 secs": how long a run of calls took, or '' when it is not known. */
export function spanLabel(startedAtMs: number | undefined, completedAtMs: number | undefined): string {
  if (!startedAtMs || !completedAtMs || completedAtMs < startedAtMs) return ''
  const seconds = Math.round((completedAtMs - startedAtMs) / 1000)
  if (seconds < 60) return seconds < 2 ? '' : `${seconds} secs`
  const minutes = Math.round(seconds / 60)
  return minutes === 1 ? '1 min' : `${minutes} mins`
}
