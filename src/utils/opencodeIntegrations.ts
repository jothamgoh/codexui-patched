/**
 * The model providers Jo can connect to OpenCode (about 340 of them, DeepSeek among them), and how
 * each one connects: an API key, a sign-in in the browser, or a way only the OpenCode app or this
 * Mac's environment can do. Kept free of Vue so the tests can load it on its own.
 */

export type OpenCodeAuthMethod = {
  type: 'key' | 'oauth' | 'external' | 'env' | (string & {})
  id?: string
  label?: string
  /** For 'env': the environment variables OpenCode reads the key from. */
  names?: string[]
  /** For 'oauth': questions to answer before the sign-in starts. */
  form?: unknown[]
}

export type OpenCodeConnection = { id: string; label: string; method: string; active: boolean }

export type OpenCodeIntegration = {
  id: string
  name: string
  methods: OpenCodeAuthMethod[]
  connections: OpenCodeConnection[]
}

export function isConnected(integration: Pick<OpenCodeIntegration, 'connections'>): boolean {
  return integration.connections.length > 0
}

/**
 * The list as the Providers page shows it: connected providers first, then the rest by name. With
 * a search, only providers whose name or id holds it, and among the rest those whose name starts
 * with it come first, so "deep" puts DeepSeek on top.
 */
export function visibleIntegrations(list: readonly OpenCodeIntegration[], query = ''): OpenCodeIntegration[] {
  const needle = normalize(query)
  const matches = needle
    ? list.filter((integration) => normalize(integration.name).includes(needle) || normalize(integration.id).includes(needle))
    : [...list]
  const rank = (integration: OpenCodeIntegration): number => {
    if (isConnected(integration)) return 0
    return needle && normalize(integration.name).startsWith(needle) ? 1 : 2
  }
  return matches.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }))
}

function normalize(text: string): string {
  return text.toLocaleLowerCase().replace(/[\s_-]+/gu, ' ').trim()
}

/** Shown only while every earlier answer named matches, as OpenCode's `when: [{ key, op: 'eq', value }]`. */
export type FormCondition = { key: string; value: string }

export type FormQuestion =
  | { kind: 'text'; key: string; label: string; placeholder: string; initial: string; when: FormCondition[] }
  | { kind: 'select'; key: string; label: string; options: Array<{ value: string; label: string }>; initial: string; when: FormCondition[] }

/** Whether a question applies, given the answers so far. */
export function questionApplies(question: Pick<FormQuestion, 'when'>, answers: Record<string, string>): boolean {
  return question.when.every((condition) => (answers[condition.key] ?? '') === condition.value)
}

/** The sign-in's answer: each question that applies, with what was typed or chosen. */
export function formAnswer(questions: FormQuestion[], answers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(questions.filter((question) => questionApplies(question, answers)).map((question) => [question.key, answers[question.key] ?? question.initial]))
}

export type ConnectOption =
  | { kind: 'key'; label: string }
  | { kind: 'oauth'; methodID: string; label: string; questions: FormQuestion[] }
  | { kind: 'elsewhere'; label: string; detail: string }

/**
 * How Jo can connect a provider here, in the order OpenCode lists them: an API key, a sign-in, or
 * a way that only works outside CodexUI, said plainly. Several ways of one kind keep their labels.
 */
export function connectOptions(integration: Pick<OpenCodeIntegration, 'name' | 'methods'>): ConnectOption[] {
  return integration.methods.flatMap((method): ConnectOption[] => {
    if (method.type === 'key') return [{ kind: 'key', label: method.label?.trim() || 'API key' }]
    if (method.type === 'oauth') {
      if (!method.id) return []
      return [{ kind: 'oauth', methodID: method.id, label: method.label?.trim() || `Sign in with ${integration.name}`, questions: formQuestions(method.form) }]
    }
    if (method.type === 'env') {
      const names = (method.names ?? []).filter(Boolean)
      return [{
        kind: 'elsewhere',
        label: 'Environment variable',
        detail: names.length > 0
          ? `OpenCode also reads ${names.join(' or ')} from this Mac's environment. That can't be set from here.`
          : "OpenCode can also read a key from this Mac's environment. That can't be set from here.",
      }]
    }
    return [{
      kind: 'elsewhere',
      label: method.label?.trim() || 'In the OpenCode app',
      detail: `Connect ${integration.name} this way in the OpenCode app on this Mac. It can't be done from here.`,
    }]
  })
}

/**
 * A sign-in's questions, as OpenCode's integration forms ask them: `{ key, title, description?,
 * type, options?, hidden? }`. A field with options is a choice, any other a text box; hidden fields
 * keep the default OpenCode gives them. Ones in another shape are left out.
 */
export function formQuestions(form: unknown[] | undefined): FormQuestion[] {
  if (!Array.isArray(form)) return []
  return form.flatMap((entry): FormQuestion[] => {
    if (!entry || typeof entry !== 'object') return []
    const record = entry as Record<string, unknown>
    const key = typeof record.key === 'string' ? record.key : ''
    if (!key || record.hidden === true) return []
    const label = text(record.title) || text(record.message) || text(record.label) || key
    const initial = text(record.default)
    const when = (Array.isArray(record.when) ? record.when : []).flatMap((condition): FormCondition[] => {
      const entry = condition && typeof condition === 'object' ? condition as Record<string, unknown> : null
      return entry && (entry.op ?? 'eq') === 'eq' && typeof entry.key === 'string' ? [{ key: entry.key, value: text(entry.value) }] : []
    })
    if (Array.isArray(record.options) && record.options.length > 0) {
      const options = record.options.flatMap((option) => {
        if (!option || typeof option !== 'object') return []
        const value = text((option as Record<string, unknown>).value)
        return value ? [{ value, label: text((option as Record<string, unknown>).label) || value }] : []
      })
      return options.length > 0 ? [{ kind: 'select', key, label, options, initial: initial || (options[0]?.value ?? ''), when }] : []
    }
    return [{ kind: 'text', key, label, placeholder: text(record.placeholder) || text(record.description), initial, when }]
  })
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** The Providers row's line: "Connected", "Connected · 2 keys, using Work", or how it connects. */
export function integrationLine(integration: OpenCodeIntegration): string {
  const { connections } = integration
  if (connections.length === 1) return 'Connected'
  if (connections.length > 1) {
    const active = connections.find((connection) => connection.active)
    return `Connected · ${String(connections.length)} connections${active ? `, using ${active.label}` : ''}`
  }
  const kinds = new Set(connectOptions(integration).map((option) => option.kind))
  if (kinds.has('key') && kinds.has('oauth')) return 'API key or sign-in'
  if (kinds.has('key')) return 'API key'
  if (kinds.has('oauth')) return 'Sign-in'
  return 'Connect in the OpenCode app'
}

/** "DeepSeek and OpenRouter", "DeepSeek, Groq and 2 more": the connected providers in a line. */
export function providerNames(providers: ReadonlyArray<{ name: string }>, max = 3): string {
  const names = providers.map((provider) => provider.name.trim()).filter(Boolean)
  if (names.length === 0) return ''
  if (names.length === 1) return names[0] ?? ''
  if (names.length <= max) return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1] ?? ''}`
  return `${names.slice(0, max - 1).join(', ')} and ${String(names.length - max + 1)} more`
}
