import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// A shell inside a CodexUI chat inherits production's settings: the Claude host socket, Telegram
// alerts, the env file holding their credentials, and ~/.codex and ~/.claude by default. Whatever a
// test starts (Vite, the bridge, a child process) runs in this environment instead, as the scratch
// instance of scripts/verify/instance.sh does, so it can reach none of them.
// scripts/check-test-isolation.mjs fails a test that starts one without it.

const root = fileURLToPath(new URL('../..', import.meta.url))

/** The Telegram notifier falls back to these when the CODEXUI_TELEGRAM_* credentials are unset. */
const TELEGRAM_FALLBACKS = new Set(['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'MY_TELEGRAM_CHAT_ID'])

/**
 * `base` with every CODEXUI_* setting and Telegram credential removed, Codex and Claude homes and an
 * empty env file in a new temporary folder, and Telegram alerts off. Web push has no switch: its
 * state lives in that empty Codex home, with no subscription to send to. cleanup() deletes the folder.
 */
export function isolatedEnv(base = process.env) {
  const dir = mkdtempSync(join(tmpdir(), 'codexui-test-env-'))
  const env = Object.fromEntries(Object.entries(base).filter(([key]) => !key.startsWith('CODEXUI_') && !TELEGRAM_FALLBACKS.has(key)))
  Object.assign(env, {
    CODEX_HOME: join(dir, 'codex-home'),
    CLAUDE_CONFIG_DIR: join(dir, 'claude-config'),
    CODEXUI_ENV_FILE: join(dir, 'empty.env'),
    CODEXUI_TELEGRAM_NOTIFICATIONS: 'off',
  })
  mkdirSync(env.CODEX_HOME)
  mkdirSync(env.CLAUDE_CONFIG_DIR)
  writeFileSync(env.CODEXUI_ENV_FILE, '')
  return { env, dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

/**
 * Puts isolatedEnv() in process.env for a server started in this process. Call it before importing
 * the server, so code that reads the environment as it loads sees only this. restore() brings back
 * every variable as it was and deletes the folder.
 */
export function isolateProcessEnv() {
  const saved = { ...process.env }
  const { env, dir, cleanup } = isolatedEnv(saved)
  replaceProcessEnv(env)
  return {
    env,
    dir,
    restore() {
      replaceProcessEnv(saved)
      cleanup()
    },
  }
}

function replaceProcessEnv(next) {
  for (const key of Object.keys(process.env)) if (!(key in next)) delete process.env[key]
  Object.assign(process.env, next)
}

/** A loopback port no server holds, as the system picks one. Vite reads port 0 as its default, 5173. */
async function freePort() {
  const probe = createNetServer()
  await new Promise((resolve, reject) => probe.once('error', reject).listen(0, '127.0.0.1', resolve))
  const { port } = probe.address()
  await new Promise((resolve) => probe.close(resolve))
  return port
}

/**
 * Serves the repo on a frontend-only Vite at a free loopback port, with process.env isolated until
 * close(). The page's fixtures answer its API requests: configFile false keeps out vite.config.ts,
 * which would start the real bridge.
 */
export async function startIsolatedVite() {
  const isolation = isolateProcessEnv()
  try {
    const [{ createServer }, { default: vue }, { default: tailwind }] = await Promise.all([
      import('vite'), import('@vitejs/plugin-vue'), import('@tailwindcss/vite'),
    ])
    const port = await freePort()
    const server = await createServer({
      root,
      configFile: false,
      // Its own cache, not node_modules/.vite, which a worktree's linked node_modules shares with another checkout.
      cacheDir: join(root, 'output/vite-e2e-cache'),
      plugins: [vue(), tailwind()],
      resolve: { alias: { '@': join(root, 'src') } },
      optimizeDeps: { include: ['vue', 'pinia', 'vue-router'] },
      server: {
        host: '127.0.0.1',
        port,
        strictPort: true,
        watch: null,
        // A linked node_modules lies outside the repo; its files (the Inter font) still load.
        fs: { allow: [root, realpathSync(join(root, 'node_modules'))] },
      },
    })
    await server.listen()
    return {
      url: `http://127.0.0.1:${port}`,
      async close() {
        let timer
        try {
          // Closed during its first dependency scan, Vite waits for ever with nothing left to run, and
          // Node would exit without the test's error. Five seconds is plenty for a normal close.
          await Promise.race([server.close(), new Promise((resolve) => { timer = setTimeout(resolve, 5000) })])
        } finally {
          clearTimeout(timer)
          isolation.restore()
        }
      },
    }
  } catch (error) {
    isolation.restore()
    throw error
  }
}
