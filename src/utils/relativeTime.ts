export function formatCompactRelativeTime(value: string, nowMs: number): string {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return 'n/a'

  const diffMs = Math.max(0, nowMs - timestamp)
  if (diffMs < 60000) return 'now'

  const minutes = Math.floor(diffMs / 60000)
  if (minutes < 60) return `${minutes.toString()}m`

  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours.toString()}h`

  return `${Math.floor(hours / 24).toString()}d`
}

/** How long ago, in Duet's words: "just now", "12 min ago", "2 h ago", "yesterday", "3 days ago", "on 4 Dec". */
export function formatTimeAgo(value: string, nowMs: number): string {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return ''

  const minutes = Math.floor(Math.max(0, nowMs - timestamp) / 60000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes.toString()} min ago`

  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours.toString()} h ago`

  const days = Math.floor(hours / 24)
  if (days < 2) return 'yesterday'
  if (days < 7) return `${days.toString()} days ago`
  return `on ${new Date(timestamp).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`
}
