/**
 * Standing rules, as in Claude Duet: what the user tells Claude once that it may do without asking,
 * or must leave alone, each a plain sentence in their words ("Add bills as to-dos without asking").
 * They live on the server, in CODEX_HOME, and every channel's chat gets them in its instructions
 * (channelService.ts). No rule loosens the one rule above them: never spend, send or delete anything
 * for the user without their explicit OK.
 */
export type StandingRules = {
  /** In the user's words and order; none empty, none twice. */
  rules: string[]
  /** When they were last saved; null before the first save. */
  updatedAtIso: string | null
}

export const MAX_STANDING_RULES = 20
export const MAX_STANDING_RULE_LENGTH = 300

/** GET reads the rules; PUT { rules } saves them. Both answer { data: StandingRules }. */
export const STANDING_RULES_PATH = '/codex-api/standing-rules'
