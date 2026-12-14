import { isIP } from 'node:net'
import { hostname as osHostname } from 'node:os'
import type { IncomingMessage, ServerResponse } from 'node:http'

/*
 * Anyone who reaches CodexUI can run commands on this computer, and a browser on this
 * computer reaches localhost. So a page from another site must not change anything (a
 * cross-site POST, or a WebSocket, which CORS never covers), and a page whose name was
 * pointed at this computer (DNS rebinding) must not be answered at all, whatever headers
 * it sends: Safari before 16.4 sends neither Origin nor Sec-Fetch-Site on a GET. Requests
 * without those headers (curl, scripts, the Watch app) are not sent by a page, so they may
 * change things; signing in is the auth middleware's job. A path with dot segments is
 * refused outright, because the bridge's URL parsing resolves them and a prefix-matched
 * route (or a gateway rule for one) would see a different path than the route that answers.
 */

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])
const HOST_HEADER = /^(?:[a-z0-9_-]+(?:\.[a-z0-9_-]+)*\.?|\[[0-9a-f:.]+\])(?::\d{1,5})?$/iu
const MAX_LOGGED_REFUSALS = 200
// "." or ".." as a path segment, literally or percent-encoded, or a backslash, which URL
// parsing treats as a slash.
const DOT_SEGMENT = /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)|\\/iu

export type RequestGuardOptions = {
  /** Other names this server answers to, such as its public address. A leading dot allows every subdomain. */
  allowedHosts?: readonly string[]
  /** This computer's name; defaults to the OS host name. */
  machineName?: string
  /**
   * The server listens only on this computer, so the only names a browser can reach it by are
   * localhost, a loopback address, or an allowed host a proxy forwards. Its network names and
   * other addresses are then refused too.
   */
  loopbackOnly?: boolean
}

export type RequestGuard = {
  /** What to tell a refused request, or null when it may go on. A WebSocket upgrade always counts as a change. */
  refusal: (req: IncomingMessage, isUpgrade?: boolean) => string | null
  middleware: (req: IncomingMessage, res: ServerResponse, next: (error?: unknown) => void) => void
  allowHost: (host: string) => void
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

function hostnameOf(hostHeader: string | undefined): string | null {
  const value = hostHeader?.trim() ?? ''
  if (!HOST_HEADER.test(value)) return null
  const name = value.startsWith('[') ? value.slice(1, value.indexOf(']')) : value.replace(/:\d+$/u, '')
  return name.replace(/\.$/u, '').toLowerCase()
}

function normalizeAllowedHost(entry: string): string | null {
  let value = entry.trim().toLowerCase()
  if (!value) return null
  if (value.includes('://')) {
    try {
      value = new URL(value).host
    } catch {
      return null
    }
  }
  const subdomains = value.startsWith('.')
  const name = hostnameOf(subdomains ? value.slice(1) : value)
  if (!name) return null
  return subdomains ? `.${name}` : name
}

function machineNames(machineName: string): Set<string> {
  const base = machineName.trim().toLowerCase().replace(/\.local\.?$/u, '')
  return base ? new Set([base, `${base}.local`]) : new Set()
}

/** The names CodexUI's own settings say it answers to: the public address and CODEXUI_ALLOWED_HOSTS. */
export function allowedHostsFromEnv(env: NodeJS.ProcessEnv = process.env): string[] {
  const entries = (env.CODEXUI_ALLOWED_HOSTS ?? '').split(/[\s,]+/u)
  const publicBaseUrl = env.CODEXUI_PUBLIC_BASE_URL?.trim()
  if (publicBaseUrl) entries.push(publicBaseUrl)
  return entries.filter((entry) => entry.trim().length > 0)
}

export function isLoopbackAddress(host: string): boolean {
  const name = host.trim().toLowerCase().replace(/^\[|\]$/gu, '')
  return name === 'localhost' || name === '::1' || name === '::ffff:127.0.0.1' || /^127(?:\.\d{1,3}){3}$/u.test(name)
}

/** Why CodexUI must not start with these settings, or null when it may. */
export function startupRefusal(options: { host: string; password: string | undefined; tunnel: boolean }): string | null {
  if (options.password) return null
  if (options.tunnel) {
    return 'CodexUI won\'t open a public tunnel without a password: anyone with the link could run commands on this computer. Drop --no-password, or put CodexUI behind an authenticated gateway such as Cloudflare Access instead.'
  }
  if (!isLoopbackAddress(options.host)) {
    return `CodexUI won't listen on ${options.host} without a password: anyone on that network could run commands on this computer. Drop --no-password, or listen on 127.0.0.1 behind an authenticated gateway.`
  }
  return null
}

export function createRequestGuard(options: RequestGuardOptions = {}): RequestGuard {
  const ownNames = machineNames(options.machineName ?? osHostname())
  const allowed = new Set<string>()
  const loggedRefusals = new Set<string>()

  const allowHost = (host: string) => {
    const entry = normalizeAllowedHost(host)
    if (entry) allowed.add(entry)
  }
  for (const host of options.allowedHosts ?? []) allowHost(host)

  const isAllowedName = (name: string): boolean => {
    if (options.loopbackOnly) {
      if (isLoopbackAddress(name)) return true
    } else {
      if (isIP(name) !== 0) return true
      if (name === 'localhost' || name.endsWith('.localhost') || ownNames.has(name)) return true
    }
    for (const entry of allowed) {
      if (entry.startsWith('.') ? name === entry.slice(1) || name.endsWith(entry) : name === entry) return true
    }
    return false
  }

  // Only for browsers that don't send Sec-Fetch-Site: the page's origin must be this server's.
  const isOwnOrigin = (origin: string, req: IncomingMessage): boolean => {
    let url: URL
    try {
      url = new URL(origin)
    } catch {
      return false
    }
    if (url.origin === 'null') return false
    const originHost = url.host.toLowerCase()
    const requestHosts = [firstHeader(req.headers.host), firstHeader(req.headers['x-forwarded-host'])]
    if (requestHosts.some((host) => host?.trim().toLowerCase() === originHost)) return true
    return allowed.has(url.hostname.toLowerCase())
  }

  const refusal = (req: IncomingMessage, isUpgrade = false): string | null => {
    if (DOT_SEGMENT.test((req.url ?? '').split('?')[0] ?? '')) {
      return 'CodexUI refused an address with "." or ".." in its path.'
    }

    // Every browser sends Host, so a request without one comes from a script, not a page.
    const hostHeader = firstHeader(req.headers.host)
    if (hostHeader !== undefined) {
      const name = hostnameOf(hostHeader)
      if (!name || !isAllowedName(name)) {
        return `CodexUI doesn't answer to "${name ?? 'this address'}". If it's your own address, add it to CODEXUI_ALLOWED_HOSTS.`
      }
    }

    const site = firstHeader(req.headers['sec-fetch-site'])?.trim().toLowerCase()
    const origin = firstHeader(req.headers.origin)?.trim()
    if (site === undefined && origin === undefined) return null

    const changesSomething = isUpgrade || !SAFE_METHODS.has((req.method ?? 'GET').toUpperCase())
    if (!changesSomething) return null
    const sameSite = site !== undefined
      ? site === 'same-origin' || site === 'none'
      : origin !== undefined && isOwnOrigin(origin, req)
    return sameSite ? null : 'CodexUI refused a request that another website sent.'
  }

  const logRefusal = (req: IncomingMessage, reason: string) => {
    const origin = firstHeader(req.headers.origin) ?? 'none'
    const key = `${reason}|${origin}|${firstHeader(req.headers.host) ?? ''}`
    if (loggedRefusals.has(key)) return
    if (loggedRefusals.size >= MAX_LOGGED_REFUSALS) loggedRefusals.clear()
    loggedRefusals.add(key)
    const path = (req.url ?? '').split('?')[0]
    console.warn(`[guard] Refused ${req.method ?? 'GET'} ${path} (origin ${origin}, host ${firstHeader(req.headers.host) ?? 'none'}): ${reason}`)
  }

  // Plain Node response calls, so Express and Vite's dev server can both mount it.
  const middleware = (req: IncomingMessage, res: ServerResponse, next: (error?: unknown) => void) => {
    const reason = refusal(req)
    if (!reason) {
      next()
      return
    }
    logRefusal(req, reason)
    res.statusCode = 403
    res.setHeader('Content-Type', 'text/plain; charset=utf-8')
    res.end(reason)
  }

  return {
    refusal: (req, isUpgrade) => {
      const reason = refusal(req, isUpgrade)
      if (reason) logRefusal(req, reason)
      return reason
    },
    middleware,
    allowHost,
  }
}
