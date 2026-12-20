import { Plugin } from "@opencode/plugin"

/**
 * Gives OpenCode chats CodexUI's own tools (to-dos, inbox cards). The tools live in CodexUI: this
 * plugin asks CodexUI for them, registers each one, and sends every call back to CodexUI with the
 * calling chat's session id, so a to-do or card lands on the right chat.
 *
 * Load it from OpenCode's global config (opencode.json), pointing `url` at CodexUI on this computer:
 *   "plugins": [{ "package": "<path to>/opencode-plugin/codexui", "options": { "url": "http://127.0.0.1:<port>" } }]
 */

type ToolSpec = { name: string; description: string; inputSchema: Record<string, unknown> }

const RETRY_MS = 60_000
const REFRESH_MS = 10 * 60_000

export default Plugin.define({
  id: "codexui",
  async setup(ctx) {
    const base = String(ctx.options.url ?? process.env.CODEXUI_URL ?? "").replace(/\/+$/u, "")
    if (!base) return
    let registration: { dispose(): Promise<void> } | null = null
    let signature = ""
    let timer: ReturnType<typeof setTimeout> | null = null

    const call = async (name: string, input: unknown, sessionID: string, messageID: string, signal: AbortSignal) => {
      const response = await fetch(`${base}/codex-api/opencode/tools/${encodeURIComponent(name)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionID, messageID, arguments: input }),
        signal,
      })
      const body = (await response.json().catch(() => ({}))) as { data?: { text?: string }; error?: string }
      if (!response.ok) throw new Error(body.error || `CodexUI answered ${response.status}.`)
      return body.data?.text || "Done."
    }

    const load = async () => {
      const response = await fetch(`${base}/codex-api/opencode/tools`, { signal: AbortSignal.timeout(10_000) })
      if (!response.ok) throw new Error(`CodexUI answered ${response.status}.`)
      const tools = ((await response.json()) as { data?: ToolSpec[] }).data ?? []
      const next = JSON.stringify(tools)
      if (next === signature) return
      const previous = registration
      registration = await ctx.tool.transform((editor) => {
        for (const tool of tools) {
          editor.add({
            name: tool.name,
            description: tool.description,
            input: tool.inputSchema as never,
            options: { codemode: false },
            execute: async (input: unknown, context) => ({
              content: await call(tool.name, input, context.sessionID, context.messageID, context.signal),
            }),
          })
        }
      })
      signature = next
      await previous?.dispose()
    }

    const schedule = (ms: number) => {
      timer = setTimeout(() => {
        load().then(() => schedule(REFRESH_MS), () => schedule(RETRY_MS))
      }, ms)
    }
    // CodexUI may start after OpenCode: keep trying, then refresh now and then for changed wording.
    await load().then(() => schedule(REFRESH_MS), () => schedule(RETRY_MS))

    return async () => {
      if (timer) clearTimeout(timer)
      await registration?.dispose()
    }
  },
})
