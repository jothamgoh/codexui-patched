/** `text` cut at the last whole word that fits in `maxLength` characters, ending in "…"; as it is when it fits. */
export function clipAtWord(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text
  const cut = text.slice(0, Math.max(0, maxLength - 1))
  const space = Math.max(cut.lastIndexOf(' '), cut.lastIndexOf('\n'))
  const kept = space > maxLength * 0.6 ? cut.slice(0, space) : cut
  return `${kept.replace(/[\s,;:–—-]+$/u, '')}…`
}

/**
 * A field a tool shortened to fit its limit instead of refusing the call: words cut to `limit`
 * characters, or a list kept to its first or last `limit` entries.
 */
export type Shortening = { field: string; limit: number; kept?: 'first' | 'last' }

function listWords(words: string[]): string {
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1) ?? ''}`
}

/** The sentence a tool's answer adds about what it shortened, starting with a space; '' when nothing was. */
export function shortenedNote(shortenings: readonly Shortening[]): string {
  const cuts = shortenings.filter((entry) => !entry.kept).map((entry) => `${entry.field} to ${String(entry.limit)} characters`)
  const kept = shortenings.filter((entry) => entry.kept).map((entry) => `the ${entry.kept ?? ''} ${String(entry.limit)} ${entry.field}`)
  if (cuts.length === 0 && kept.length === 0) return ''
  const parts = [
    cuts.length > 0 ? `${listWords(cuts)}, cut at a word and ending in "…"` : '',
    kept.length > 0 ? `kept only ${listWords(kept)}` : '',
  ].filter(Boolean)
  return ` Shortened to fit: ${parts.join('; ')}.`
}
