import { randomUUID } from 'node:crypto'
import { readFileSync, rmSync } from 'node:fs'
import { link, readFile, rename, rm, writeFile } from 'node:fs/promises'

/**
 * A lease one process holds through a file that names its pid. The lease is free when the file is
 * missing, unreadable, or names a process that has ended. CodexUI runs schedules only in the
 * process holding codexui-scheduler.lock, so a second server on the same CODEX_HOME runs none.
 */
export type ProcessLease = {
  /** Whether this process holds the lease, taking it when it is free. */
  acquire: () => Promise<boolean>
  /** The pid the file names; null when the lease is free. */
  holder: () => Promise<number | null>
  /** Frees the lease when this process holds it. */
  release: () => void
}

type ProcessLeaseOptions = {
  /** This process; tests stand in for others. */
  pid?: number
  isAlive?: (pid: number) => boolean
}

function errorCode(error: unknown): unknown {
  return error !== null && typeof error === 'object' ? (error as { code?: unknown }).code : undefined
}

/** Signal 0 checks a process exists; EPERM means it does, under another user. */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return errorCode(error) === 'EPERM'
  }
}

function readPid(text: string | null): number | null {
  const pid = Number((text ?? '').trim())
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null
}

export function createProcessLease(path: string, options: ProcessLeaseOptions = {}): ProcessLease {
  const pid = options.pid ?? process.pid
  const isAlive = options.isAlive ?? isProcessAlive
  const content = `${pid.toString()}\n`

  const readText = (file: string): Promise<string | null> => readFile(file, 'utf8').catch((error: unknown) => {
    if (errorCode(error) === 'ENOENT') return null
    throw error
  })

  /** Creates the file with its pid in one step, as a link to a finished temporary file; false when it exists. */
  const create = async (): Promise<boolean> => {
    const temporary = `${path}.tmp-${pid.toString()}-${randomUUID()}`
    await writeFile(temporary, content, { encoding: 'utf8', mode: 0o600 })
    try {
      await link(temporary, path)
      return true
    } catch (error) {
      if (errorCode(error) === 'EEXIST') return false
      throw error
    } finally {
      await rm(temporary, { force: true })
    }
  }

  const acquire = async (): Promise<boolean> => {
    if (await create()) return true
    const seen = await readText(path)
    if (seen === null) return create()
    const holder = readPid(seen)
    if (holder === pid) return true
    if (holder !== null && isAlive(holder)) return false
    // Free: move the file aside first, so of two processes taking it over only one removes it.
    const aside = `${path}.stale-${pid.toString()}-${randomUUID()}`
    try {
      await rename(path, aside)
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return create()
      throw error
    }
    if ((await readText(aside)) !== seen) {
      // Another process took it over between the read and the move: give its file back.
      await link(aside, path).catch(() => undefined)
      await rm(aside, { force: true })
      return false
    }
    await rm(aside, { force: true })
    return create()
  }

  const holder = async (): Promise<number | null> => {
    const named = readPid(await readText(path))
    return named !== null && (named === pid || isAlive(named)) ? named : null
  }

  const release = (): void => {
    try {
      if (readPid(readFileSync(path, 'utf8')) === pid) rmSync(path, { force: true })
    } catch {
      // Nothing to free.
    }
  }

  return { acquire, holder, release }
}
