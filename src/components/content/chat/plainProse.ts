/**
 * Markdown a chat wrote, as the plain prose a small card shows, such as the start of a task's
 * reply in the feed: no quote markers, headings, list bullets, emphasis or code ticks, each link
 * and picture as its words, and paths under the home folder as `~/…`, as the rest of the app shows
 * them. Line breaks stay; a line that only held markup goes. Code keeps its characters.
 */
export function plainProse(markdown: string, homeDirectory = ''): string {
  let inFence = false
  const lines: string[] = []
  for (const line of markdown.replace(/\r\n?/gu, '\n').split('\n')) {
    if (/^\s*(?:```|~~~)/u.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence || !line.trim()) {
      lines.push(line.trimEnd())
      continue
    }
    const words = plainLine(line)
    if (words) lines.push(words)
  }
  return withHomeAsTilde(lines.join('\n').replace(/\n{3,}/gu, '\n\n').trim(), homeDirectory)
}

/** One line of prose without its markup; '' when it held nothing else, as a rule or a lone `>`. */
function plainLine(line: string): string {
  const unquoted = line.replace(/^\s*(?:>\s?)+/u, '')
  if (/^\s*(?:([-*_])(?:\s*\1){2,}|=+)\s*$/u.test(unquoted)) return ''
  const text = unquoted
    .replace(/^\s{0,3}#{1,6}(?:\s+|$)/u, '')
    .replace(/^\s*[-*+]\s+/u, '')
  // Code keeps its characters: set it aside until the markup around it is gone.
  const code: string[] = []
  const words = text
    .replace(/(`+)(.+?)\1/gu, (_match, _ticks: string, inner: string) => `\u0000${String(code.push(inner.trim() || inner) - 1)}\u0000`)
    .replace(/!\[([^\]]*)\]\((?:[^()\s]|\([^()\s]*\))*(?:\s+"[^"]*")?\)/gu, '$1')
    .replace(/\[([^\]]+)\]\((?:[^()\s]|\([^()\s]*\))*(?:\s+"[^"]*")?\)/gu, '$1')
    .replace(/<((?:https?:\/\/|mailto:)[^\s>]+)>/gu, '$1')
    .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/gu, '$1')
    .replace(/(?<![\p{L}\p{N}_])__(?=\S)(.+?)(?<=\S)__(?![\p{L}\p{N}_])/gu, '$1')
    .replace(/\*(?=\S)(.+?)(?<=\S)\*/gu, '$1')
    .replace(/(?<![\p{L}\p{N}_])_(?=\S)(.+?)(?<=\S)_(?![\p{L}\p{N}_])/gu, '$1')
    .replace(/~~(?=\S)(.+?)(?<=\S)~~/gu, '$1')
    // What an excerpt cut short leaves open, such as "`/Users/you/notes/long-na…".
    .replace(/\*\*|`+/gu, '')
    .replace(/\u0000(\d+)\u0000/gu, (_match, index: string) => code[Number(index)] ?? '')
  return words.trim()
}

/** Every path under the home folder as `~/…`, and the home folder itself as `~`, as displayFolderPath reads one. */
function withHomeAsTilde(text: string, homeDirectory: string): string {
  const home = homeDirectory.trim().replace(/\/+$/u, '')
  if (!home) return text
  const escaped = home.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  // Not inside a longer path or name ("/Users/you2", "/Users/you.old"), nor in a file:// address.
  return text.replace(new RegExp(`(?<![\\w./~-])${escaped}(?=/|$|[^\\w.-]|\\.(?:[^\\w-]|$))`, 'gu'), '~')
}
