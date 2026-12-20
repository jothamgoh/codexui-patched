/**
 * What an OpenCode chat has cost so far, in US dollars. OpenCode prices each reply from the
 * provider's rates; Codex and Claude chats run on a plan, so they never show a cost.
 */

/**
 * "$1.24" from 10 cents up, two significant digits below that ("$0.0023", "$0.057"), and
 * "<$0.0001" for less. Nothing ('') for a free chat or no cost at all.
 */
export function formatCostUsd(cost: number | null | undefined): string {
  if (typeof cost !== 'number' || !Number.isFinite(cost) || cost <= 0) return ''
  if (cost < 0.0001) return '<$0.0001'
  const small = Number(cost.toPrecision(2))
  if (small < 0.1) return `$${String(small)}`
  return `$${cost.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

/**
 * A chat's cost from what is known: its row in the chat list and the latest token-usage update.
 * A chat's total only grows, so the larger is the newer.
 */
export function latestCostUsd(...costs: Array<number | null | undefined>): number | null {
  const known = costs.filter((cost): cost is number => typeof cost === 'number' && Number.isFinite(cost) && cost >= 0)
  return known.length > 0 ? Math.max(...known) : null
}
