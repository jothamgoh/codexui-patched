import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname } from 'node:path'
import { Command } from 'commander'
import qrcode from 'qrcode-terminal'
import { createServer as createApp } from '../server/httpServer.js'
import { isLoopbackAddress, startupRefusal } from '../server/requestGuard.js'
import { generatePassword } from '../server/password.js'
import { getCodexUiChildEnv, loadCodexUiEnv } from '../server/envFile.js'
import { startClaudeProcessHost } from '../server/claudeProcessHost.js'
import { dryRunAutomationMigration } from '../server/automationMigration.js'

const program = new Command().name('codexui').description('Web interface for Codex app-server')
const __dirname = dirname(fileURLToPath(import.meta.url))

async function readCliVersion(): Promise<string> {
  try {
    const packageJsonPath = join(__dirname, '..', 'package.json')
    const raw = await readFile(packageJsonPath, 'utf8')
    const parsed = JSON.parse(raw) as { version?: unknown }
    return typeof parsed.version === 'string' ? parsed.version : 'unknown'
  } catch {
    return 'unknown'
  }
}

function isTermuxRuntime(): boolean {
  return Boolean(process.env.TERMUX_VERSION || process.env.PREFIX?.includes('/com.termux/'))
}

function canRun(command: string, args: string[] = []): boolean {
  const result = spawnSync(command, args, { env: getCodexUiChildEnv(), stdio: 'ignore' })
  return result.status === 0
}

function runOrFail(command: string, args: string[], label: string): void {
  const result = spawnSync(command, args, { env: getCodexUiChildEnv(), stdio: 'inherit' })
  if (result.status !== 0) {
    throw new Error(`${label} failed with exit code ${String(result.status ?? -1)}`)
  }
}

function runWithStatus(command: string, args: string[]): number {
  const result = spawnSync(command, args, { env: getCodexUiChildEnv(), stdio: 'inherit' })
  return result.status ?? -1
}

function getUserNpmPrefix(): string {
  return join(homedir(), '.npm-global')
}

function resolveCodexCommand(): string | null {
  if (canRun('codex', ['--version'])) {
    return 'codex'
  }

  const userCandidate = join(getUserNpmPrefix(), 'bin', 'codex')
  if (existsSync(userCandidate) && canRun(userCandidate, ['--version'])) {
    return userCandidate
  }

  const prefix = process.env.PREFIX?.trim()
  if (!prefix) {
    return null
  }
  const candidate = join(prefix, 'bin', 'codex')
  if (existsSync(candidate) && canRun(candidate, ['--version'])) {
    return candidate
  }
  return null
}

function hasCodexAuth(): boolean {
  const codexHome = process.env.CODEX_HOME?.trim() || join(homedir(), '.codex')
  return existsSync(join(codexHome, 'auth.json'))
}

function ensureCodexInstalled(): string | null {
  let codexCommand = resolveCodexCommand()
  if (!codexCommand) {
    const installWithFallback = (pkg: string, label: string): void => {
      const status = runWithStatus('npm', ['install', '-g', pkg])
      if (status === 0) {
        return
      }
      if (isTermuxRuntime()) {
        throw new Error(`${label} failed with exit code ${String(status)}`)
      }
      const userPrefix = getUserNpmPrefix()
      console.log(`\nGlobal npm install requires elevated permissions. Retrying with --prefix ${userPrefix}...\n`)
      runOrFail('npm', ['install', '-g', '--prefix', userPrefix, pkg], `${label} (user prefix)`)
      process.env.PATH = `${join(userPrefix, 'bin')}:${process.env.PATH ?? ''}`
    }

    if (isTermuxRuntime()) {
      console.log('\nCodex CLI not found. Installing Termux-compatible Codex CLI from npm...\n')
      installWithFallback('@mmmbuto/codex-cli-termux', 'Codex CLI install')
      codexCommand = resolveCodexCommand()
      if (!codexCommand) {
        console.log('\nTermux npm package did not expose `codex`. Installing official CLI fallback...\n')
        installWithFallback('@openai/codex', 'Codex CLI fallback install')
      }
    } else {
      console.log('\nCodex CLI not found. Installing official Codex CLI from npm...\n')
      installWithFallback('@openai/codex', 'Codex CLI install')
    }

    codexCommand = resolveCodexCommand()
    if (!codexCommand && !isTermuxRuntime()) {
      // Non-Termux path should resolve after official package install.
      throw new Error('Official Codex CLI install completed but binary is still not available in PATH')
    }
    if (!codexCommand && isTermuxRuntime()) {
      codexCommand = resolveCodexCommand()
    }
    if (!codexCommand) {
      throw new Error('Codex CLI install completed but binary is still not available in PATH')
    }
    console.log('\nCodex CLI installed.\n')
  }
  return codexCommand
}

function resolvePassword(input: string | boolean): string | undefined {
  if (input === false) {
    return undefined
  }
  if (typeof input === 'string') {
    return input
  }
  const configuredPassword = process.env.CODEXUI_PASSWORD?.trim()
  if (configuredPassword) {
    return configuredPassword
  }
  return generatePassword()
}

function printTermuxKeepAlive(lines: string[]): void {
  if (!isTermuxRuntime()) {
    return
  }
  lines.push('')
  lines.push('  Android/Termux keep-alive:')
  lines.push('  1) Keep this Termux session open (do not swipe it away).')
  lines.push('  2) Disable battery optimization for Termux in Android settings.')
  lines.push('  3) Optional: run `termux-wake-lock` in another shell.')
}

function openBrowser(url: string): void {
  const command = process.platform === 'darwin'
    ? { cmd: 'open', args: [url] }
    : process.platform === 'win32'
      ? { cmd: 'cmd', args: ['/c', 'start', '', url] }
      : { cmd: 'xdg-open', args: [url] }

  const child = spawn(command.cmd, command.args, {
    detached: true,
    env: getCodexUiChildEnv(),
    stdio: 'ignore',
  })
  child.on('error', () => {})
  child.unref()
}

function parseCloudflaredUrl(chunk: string): string | null {
  const urlMatch = chunk.match(/https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/g)
  if (!urlMatch || urlMatch.length === 0) {
    return null
  }
  return urlMatch[urlMatch.length - 1] ?? null
}

async function startCloudflaredTunnel(localPort: number): Promise<{
  process: ReturnType<typeof spawn>
  url: string
}> {
  return new Promise((resolve, reject) => {
    const child = spawn('cloudflared', ['tunnel', '--url', `http://localhost:${String(localPort)}`], {
      env: getCodexUiChildEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    const timeout = setTimeout(() => {
      child.kill('SIGTERM')
      reject(new Error('Timed out waiting for cloudflared tunnel URL'))
    }, 20000)

    const handleData = (value: Buffer | string) => {
      const text = String(value)
      const parsedUrl = parseCloudflaredUrl(text)
      if (!parsedUrl) {
        return
      }
      clearTimeout(timeout)
      child.stdout?.off('data', handleData)
      child.stderr?.off('data', handleData)
      resolve({ process: child, url: parsedUrl })
    }

    const onError = (error: Error) => {
      clearTimeout(timeout)
      reject(new Error(`Failed to start cloudflared: ${error.message}`))
    }

    child.once('error', onError)
    child.stdout?.on('data', handleData)
    child.stderr?.on('data', handleData)

    child.once('exit', (code) => {
      if (code === 0) {
        return
      }
      clearTimeout(timeout)
      reject(new Error(`cloudflared exited before providing a URL (code ${String(code)})`))
    })
  })
}

function listenWithFallback(server: ReturnType<typeof createServer>, startPort: number, host?: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const attempt = (port: number) => {
      const onError = (error: NodeJS.ErrnoException) => {
        server.off('listening', onListening)
        if (error.code === 'EADDRINUSE' || error.code === 'EACCES') {
          attempt(port + 1)
          return
        }
        reject(error)
      }
      const onListening = () => {
        server.off('error', onError)
        resolve(port)
      }

      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(port, host)
    }

    attempt(startPort)
  })
}

async function startServer(options: {
  envFile?: string
  openBrowser: boolean
  port: string
  host?: string
  password: string | boolean
  tunnel: boolean
}) {
  const loadedEnv = loadCodexUiEnv({
    appRootDir: join(__dirname, '..'),
    explicitPath: options.envFile,
  })
  if (loadedEnv) {
    console.log(`\n[config] Loaded environment from ${loadedEnv.path}`)
  }
  const host = options.host ?? '127.0.0.1'
  const password = resolvePassword(options.password)
  const refusal = startupRefusal({ host, password, tunnel: options.tunnel })
  if (refusal) {
    console.error(`\n${refusal}\n`)
    process.exit(1)
  }
  const version = await readCliVersion()
  const codexCommand = ensureCodexInstalled() ?? resolveCodexCommand()
  if (!hasCodexAuth() && codexCommand) {
    console.log('\nCodex is not logged in. Starting `codex login`...\n')
    runOrFail(codexCommand, ['login'], 'Codex login')
  }
  const requestedPort = parseInt(options.port, 10)
  // The tunnel reaches this server from 127.0.0.1, so while it runs nothing counts as local.
  const { app, dispose, attachWebSocket, allowHost } = createApp({
    password,
    trustLoopback: !options.tunnel,
    loopbackOnly: isLoopbackAddress(host),
  })
  const server = createServer(app)
  attachWebSocket(server)
  const port = await listenWithFallback(server, requestedPort, host)
  let tunnelChild: ReturnType<typeof spawn> | null = null
  let tunnelUrl: string | null = null

  if (options.tunnel) {
    try {
      const tunnel = await startCloudflaredTunnel(port)
      tunnelChild = tunnel.process
      tunnelUrl = tunnel.url
      allowHost(tunnel.url)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.warn(`\n[cloudflared] Tunnel not started: ${message}`)
    }
  }

  const lines = [
    '',
    'Codex Web Local is running!',
    `  Version:  ${version}`,
    '  GitHub:   https://github.com/jothamgoh/codexui-patched',
    '',
    `  Local:    http://localhost:${String(port)}`,
  ]

  if (port !== requestedPort) {
    lines.push(`  Requested port ${String(requestedPort)} was unavailable; using ${String(port)}.`)
  }

  if (password) {
    lines.push(`  Password: ${password}`)
  }
  if (tunnelUrl) {
    lines.push(`  Tunnel:   ${tunnelUrl}`)
    lines.push('')
    lines.push('  Tunnel QR code:')
    lines.push(`  URL:      ${tunnelUrl}`)
  }

  printTermuxKeepAlive(lines)
  lines.push('')
  console.log(lines.join('\n'))
  if (tunnelUrl) {
    qrcode.generate(tunnelUrl, { small: true })
    console.log('')
  }
  if (options.openBrowser) {
    openBrowser(`http://localhost:${String(port)}`)
  }

  let disposed = false
  function shutdown() {
    console.log('\nShutting down...')
    if (tunnelChild && !tunnelChild.killed) {
      tunnelChild.kill('SIGTERM')
    }
    // Dispose first: it records which chats a restart interrupts. Waiting for
    // open browser connections could outlast launchd's patience and lose that.
    if (!disposed) {
      disposed = true
      dispose()
    }
    server.close(() => process.exit(0))
    // Event streams never end on their own; do not wait for them.
    server.closeAllConnections()
    setTimeout(() => process.exit(1), 5000).unref()
  }

  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

async function runLogin() {
  const codexCommand = ensureCodexInstalled() ?? 'codex'
  console.log('\nStarting `codex login`...\n')
  runOrFail(codexCommand, ['login'], 'Codex login')
}

program
  .option('-p, --port <port>', 'port to listen on', '5999')
  .option('--host <host>', 'address to listen on; 0.0.0.0 reaches your network and needs a password', '127.0.0.1')
  .option('--env-file <path>', 'load runtime configuration and secrets from an env file')
  .option('--password <pass>', 'set a specific password')
  .option('--no-password', 'disable password protection')
  .option('--open-browser', 'open the local URL after startup', true)
  .option('--no-open-browser', 'do not open a browser after startup')
  .option('--tunnel', 'open a public cloudflared quick tunnel; needs a password', false)
  .option('--no-tunnel', 'do not open a tunnel (the default)')
  .action(async (opts: {
    envFile?: string
    openBrowser: boolean
    port: string
    host?: string
    password: string | boolean
    tunnel: boolean
  }) => {
    await startServer(opts)
  })

program.command('login').description('Install/check Codex CLI and run `codex login`').action(runLogin)

program
  .command('claude-host')
  .description('Start Claude Code for a CodexUI service from this login session (keeps Claude sign-in available)')
  .option('--socket <path>', 'Unix socket to listen on', join(homedir(), '.config', 'codexui', 'claude-host.sock'))
  .action(async (opts: { socket: string }) => {
    const server = await startClaudeProcessHost(opts.socket)
    console.log(`[claude-host] Listening on ${opts.socket}`)
    const stop = () => {
      server.close()
      process.exit(0)
    }
    process.on('SIGINT', stop)
    process.on('SIGTERM', stop)
  })

program
  .command('migrate-automations')
  .description('Show how the old Scheduled tasks move onto tasks; CodexUI moves them itself when it starts')
  .option('--dry-run', 'print what moving them would do, and write nothing')
  .action(async (opts: { dryRun?: boolean }) => {
    if (!opts.dryRun) throw new Error('CodexUI moves the old scheduled tasks itself when it starts. Add --dry-run to see what it will do.')
    console.log(await dryRunAutomationMigration(process.env.CODEX_HOME?.trim() || join(homedir(), '.codex')))
  })

program.command('help').description('Show codexui command help').action(() => {
  program.outputHelp()
})

program.parseAsync(process.argv).catch((error) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`\nFailed to run codexui: ${message}`)
  process.exit(1)
})
