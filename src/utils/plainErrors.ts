/**
 * The error a reply stopped with, in plain words for the page and for pushes: what happened and
 * what to do, with the code last. Only the raw formats Claude Code and Codex use are rewritten
 * ("API Error: 529 {…}", "unexpected status 503 …"); any other text, such as CodexUI's own
 * messages or a reply, comes back as it was. Chats still get the raw error in their [Task] notes.
 */

type RawError = { agent: 'Claude' | 'Codex'; status: number | null; rest: string }

/** Claude Code: `API Error: 529 {"type":"error",…}`, `API Error (model): 500 …`, `API Error: Connection error.` */
const CLAUDE_API = /^API Error(?:\s*\([^)]*\))?:\s*(?:(\d{3})\b)?\s*([\s\S]*)$/u
/** Codex: `unexpected status 503 Service Unavailable: …`, `exceeded retry limit, last status: 429 …`, `stream disconnected …`. */
const CODEX_STATUS = /^(?:unexpected status|exceeded retry limit, last status:)\s*(\d{3})\b\s*([\s\S]*)$/iu
const CODEX_STREAM = /^stream disconnected before completion\b([\s\S]*)$/iu

function readRawError(text: string): RawError | null {
  const claude = CLAUDE_API.exec(text)
  if (claude) return { agent: 'Claude', status: claude[1] ? Number(claude[1]) : null, rest: claude[2] ?? '' }
  const codex = CODEX_STATUS.exec(text)
  if (codex) return { agent: 'Codex', status: Number(codex[1]), rest: codex[2] ?? '' }
  const stream = CODEX_STREAM.exec(text)
  if (stream) return { agent: 'Codex', status: null, rest: `Connection error${stream[1] ?? ''}` }
  return null
}

/** The `"message"` an API error's JSON body carries, without its last full stop; '' when it has none. */
function apiMessage(rest: string): string {
  const match = /"message"\s*:\s*"((?:[^"\\]|\\.)*)"/u.exec(rest)
  return (match?.[1] ?? '').replace(/\\(.)/gu, '$1').trim().replace(/\.$/u, '')
}

const TOO_LONG = /prompt is too long|too many tokens|context (?:length|window)|maximum context/iu

export function plainErrorText(raw: string): string {
  const text = raw.trim()
  const error = readRawError(text)
  if (!error) return text
  const { agent, status, rest } = error
  const code = status === null ? '' : ` (error ${String(status)})`
  if (status === null) {
    if (/^Request was aborted/iu.test(rest)) return 'The reply was stopped before it finished.'
    if (/timed? ?out|ETIMEDOUT/iu.test(rest)) return `${agent} took too long to answer. Try again.`
    if (/connection|ECONN|ENOTFOUND|EAI_AGAIN|socket hang up|fetch failed|network/iu.test(rest)) return `Lost the connection to ${agent}'s servers. Try again in a minute.`
    return text
  }
  if (status === 529 || /overloaded/iu.test(rest)) return `${agent} was too busy to answer${code}. Try again in a minute.`
  if (status === 429) return `${agent} hit a rate limit${code}. Try again in a minute.`
  if (status === 401) return `${agent}'s sign-in has run out${code}. Sign in again under Accounts.`
  if (status === 403) return `${agent}'s account isn't allowed to do that${code}.`
  if (TOO_LONG.test(rest)) return `This chat is too long for ${agent} to read in one go${code}. Start a new chat to carry on.`
  if (status >= 500) return `${agent}'s servers had a problem${code}. Try again in a minute.`
  const message = apiMessage(rest)
  if (status >= 400) return `${agent} couldn't take that request${code}${message ? `: ${message}` : ''}.`
  return `${agent} stopped with an error${code}. Try again.`
}
