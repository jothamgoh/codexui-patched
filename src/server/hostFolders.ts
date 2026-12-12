import { constants } from 'node:fs'
import { access, opendir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import type { HostFolderListing } from '../types/hostFolders'

export class HostFolderError extends Error {
  constructor(message: string, readonly statusCode: number) { super(message) }
}

/** A path as the browser sends it: empty or `~` is home, `~/…` is under it, anything else must be absolute. */
function requestedFolder(pathValue: string, homePath: string): string {
  const input = pathValue.trim()
  const requested = !input || input === '~' ? homePath
    : input.startsWith('~/') || input.startsWith('~\\') ? join(homePath, input.slice(2)) : input
  if (!isAbsolute(requested) || requested.includes('\0')) throw new HostFolderError('Enter a full folder path, or start from Home.', 400)
  return requested
}

function folderError(error: unknown): HostFolderError {
  if (error instanceof HostFolderError) return error
  const code = (error as NodeJS.ErrnoException).code
  if (code === 'EACCES' || code === 'EPERM') return new HostFolderError('CodexUI cannot read this folder. Choose another folder or check its permissions on the computer.', 403)
  if (code === 'ENOENT' || code === 'ENOTDIR') return new HostFolderError('This folder is unavailable. Choose another folder or check the path.', 404)
  return new HostFolderError('Could not read this folder. Try again.', 500)
}

/** Browse one host directory. This never opens files or creates project state. */
export async function listHostFolders(pathValue = '', showHidden = false, homePath = homedir()): Promise<HostFolderListing> {
  const requested = requestedFolder(pathValue, homePath)
  try {
    const path = await realpath(requested)
    if (!(await stat(path)).isDirectory()) throw new HostFolderError('Choose a folder, not a file.', 400)
    const folders: HostFolderListing['folders'] = []
    let inspected = 0
    let truncated = false
    for await (const entry of await opendir(path)) {
      if (++inspected > 10_000) { truncated = true; break }
      if (!showHidden && entry.name.startsWith('.')) continue
      const entryPath = join(path, entry.name)
      const directory = entry.isDirectory() || (entry.isSymbolicLink() && await stat(entryPath).then((info) => info.isDirectory(), () => false))
      if (!directory) continue
      if (folders.length === 500) { truncated = true; break }
      folders.push({ name: entry.name, path: entryPath })
    }
    folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))
    const parentPath = dirname(path)
    return { path, parentPath: parentPath === path ? null : parentPath, homePath, folders, truncated }
  } catch (error) {
    throw folderError(error)
  }
}

/**
 * A folder the browser picked for chats to run in, checked as listHostFolders checks a folder: a
 * full path (or one under `~`) to an existing folder CodexUI can open. Answers the path as given,
 * tidied, not resolved through links, so chats in it group with the other chats there.
 */
export async function checkHostFolder(pathValue: string, homePath = homedir()): Promise<string> {
  const requested = requestedFolder(pathValue, homePath)
  try {
    if (!(await stat(await realpath(requested))).isDirectory()) throw new HostFolderError('Choose a folder, not a file.', 400)
    await access(requested, constants.R_OK | constants.X_OK)
  } catch (error) {
    throw folderError(error)
  }
  return resolve(requested)
}
