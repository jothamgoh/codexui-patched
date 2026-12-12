import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { writeFileSync } from 'node:fs'
import { mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

async function loadModule(path) {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL(path, import.meta.url))],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
}

const { createProcessLease, isProcessAlive } = await loadModule('../src/server/processLease.ts')

async function tempLock(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'codexui-lease-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return { directory, path: join(directory, 'codexui-scheduler.lock') }
}

/** A process that runs until the test ends. */
async function liveProcess(t) {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60_000)'], { stdio: 'ignore' })
  await once(child, 'spawn')
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill()
  })
  return child.pid
}

/** The pid of a process that has ended. */
async function endedPid() {
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
  await once(child, 'exit')
  return child.pid
}

test('a free lease is taken: the file names this process, for this user only; taking it again keeps it', async (t) => {
  const { directory, path } = await tempLock(t)
  const lease = createProcessLease(path)
  assert.equal(await lease.holder(), null)
  assert.equal(await lease.acquire(), true)
  assert.equal(await readFile(path, 'utf8'), `${String(process.pid)}\n`)
  assert.equal((await stat(path)).mode & 0o777, 0o600)
  assert.equal(await lease.acquire(), true)
  assert.equal(await lease.holder(), process.pid)
  assert.deepEqual(await readdir(directory), ['codexui-scheduler.lock'], 'no temporary file is left behind')
})

test('a lease a live process holds is not taken; one whose process ended, or an unreadable file, is', async (t) => {
  const { path } = await tempLock(t)
  const live = await liveProcess(t)
  assert.equal(isProcessAlive(live), true)
  await writeFile(path, `${String(live)}\n`)
  const lease = createProcessLease(path)
  assert.equal(await lease.acquire(), false)
  assert.equal(await lease.holder(), live)
  assert.equal(await readFile(path, 'utf8'), `${String(live)}\n`, 'the live holder keeps its file')

  const ended = await endedPid()
  assert.equal(isProcessAlive(ended), false)
  await writeFile(path, `${String(ended)}\n`)
  assert.equal(await lease.holder(), null, "an ended process's lease is free")
  assert.equal(await lease.acquire(), true)
  assert.equal(await readFile(path, 'utf8'), `${String(process.pid)}\n`)

  for (const damaged of ['', 'not a pid', '-4', '0']) {
    await writeFile(path, damaged)
    assert.equal(await createProcessLease(path).acquire(), true, JSON.stringify(damaged))
    assert.equal(await readFile(path, 'utf8'), `${String(process.pid)}\n`)
  }
})

test("release frees the holder's own lease, never another process's", async (t) => {
  const { path } = await tempLock(t)
  const live = await liveProcess(t)
  await writeFile(path, `${String(live)}\n`)
  createProcessLease(path).release()
  assert.equal(await readFile(path, 'utf8'), `${String(live)}\n`)

  await rm(path)
  const lease = createProcessLease(path)
  await lease.acquire()
  lease.release()
  await assert.rejects(readFile(path, 'utf8'), { code: 'ENOENT' })
  lease.release()
})

test("of two processes taking over an ended holder's lease at once, exactly one gets it", async (t) => {
  const { directory, path } = await tempLock(t)
  const ended = await endedPid()
  const pids = [70_001, 70_002]
  const isAlive = (pid) => pids.includes(pid)
  const [first, second] = pids.map((pid) => createProcessLease(path, { pid, isAlive }))
  for (let round = 0; round < 50; round += 1) {
    await writeFile(path, `${String(ended)}\n`)
    const taken = await Promise.all([first.acquire(), second.acquire()])
    assert.equal(taken.filter(Boolean).length, 1, `round ${String(round)}: ${JSON.stringify(taken)}`)
    assert.equal(await readFile(path, 'utf8'), `${String(pids[taken.indexOf(true)])}\n`)
  }
  assert.deepEqual(await readdir(directory), ['codexui-scheduler.lock'])
})

test('a taker that read an ended holder before another process took the lease over leaves the new holder alone', async (t) => {
  const { directory, path } = await tempLock(t)
  const ended = await endedPid()
  await writeFile(path, `${String(ended)}\n`)
  const winner = 70_001
  const slow = createProcessLease(path, {
    pid: 70_002,
    isAlive: (pid) => {
      // While the slow taker finds the pid it read has ended, the winner takes the lease over.
      if (pid === ended) writeFileSync(path, `${String(winner)}\n`)
      return pid === winner
    },
  })
  assert.equal(await slow.acquire(), false)
  assert.equal(await readFile(path, 'utf8'), `${String(winner)}\n`, 'the winner keeps its lease')
  assert.deepEqual(await readdir(directory), ['codexui-scheduler.lock'])
})
