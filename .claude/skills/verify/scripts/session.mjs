// Playwright session against the verify instance. Import from a scenario file
// saved under output/verify/<run>/ so `playwright` resolves from the repo.
//   import { openSession } from '../../../.claude/skills/verify/scripts/session.mjs'
//   const s = await openSession({ run: 'my-run', mobile: true })
//   await s.go('/scheduled'); await s.shot('01-list'); ...; await s.close()
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium, webkit, devices } from 'playwright'

const repo = fileURLToPath(new URL('../../../../', import.meta.url))
const port = process.env.VERIFY_PORT || '5181'
const base = `http://127.0.0.1:${port}`
const PRODUCTION_PORT = '5999'
/** Requests that would act on a real account: signing out, or spending a rate-limit reset. */
const ACCOUNT_ACTIONS = new Set(['account/logout', 'account/rateLimitResetCredit/consume'])

function accountAction(request) {
  const { pathname } = new URL(request.url())
  if (request.method() !== 'POST') return null
  if (/^\/codex-api\/providers\/[^/]+\/logout$/.test(pathname)) return 'sign-out'
  if (pathname !== '/codex-api/rpc') return null
  try { return ACCOUNT_ACTIONS.has(request.postDataJSON()?.method) ? request.postDataJSON().method : null } catch { return null }
}

export async function openSession({ run, mobile = false, engine = 'chromium' } = {}) {
  if (!run) throw new Error('openSession needs { run } to name the evidence folder')
  if (port === PRODUCTION_PORT) throw new Error('port 5999 is production CodexUI; verify drives only the scratch instance (VERIFY_PORT, default 5181)')
  const evidence = `${repo}output/verify/${run}`
  await mkdir(evidence, { recursive: true })
  const browser = await (engine === 'webkit' ? webkit : chromium).launch({ headless: true })
  const context = await browser.newContext(mobile ? { ...devices['iPhone 13'] } : { viewport: { width: 1280, height: 860 } })
  const page = await context.newPage()
  const errors = []
  const log = []
  // The app only talks to its own origin. Anything else (production, a public hostname) is aborted,
  // and account actions are aborted even on the scratch instance, which may hold a copied login.
  await context.route('**/*', (route) => {
    const request = route.request()
    const blocked = new URL(request.url()).origin !== base ? `another origin: ${request.url()}` : accountAction(request)
    if (!blocked) return route.continue()
    log.push(`blocked ${blocked}`)
    return route.abort('blockedbyclient')
  })
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
  return {
    page, base, evidence, errors,
    go: (route) => page.goto(`${base}/#${route}`),
    note: (line) => { log.push(line); console.log(line) },
    shot: async (name) => { const path = `${evidence}/${name}.png`; await page.screenshot({ path }); log.push(`screenshot ${path}`) },
    snapshot: async (name) => { await writeFile(`${evidence}/${name}.aria.yml`, await page.locator('body').ariaSnapshot()) },
    close: async () => {
      await writeFile(`${evidence}/log.txt`, [...log, '', 'browser errors:', ...(errors.length ? errors : ['none'])].join('\n') + '\n')
      await browser.close()
    },
  }
}
