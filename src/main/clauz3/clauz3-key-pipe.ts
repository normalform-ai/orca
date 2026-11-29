import { closeSync, constants, openSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'

/** What `clauz3 … --approver-key-fd` writes to the descriptor: one JSON line. */
export type Clauz3HandedKey = { origin: string; key: string }

export type Clauz3KeyPipe = {
  /** The FIFO the launch command opens as the handoff descriptor (`3>'<path>'`). */
  path: string
  /** The key, once clauz3's service is ready; rejects on timeout or a malformed line. */
  received: Promise<Clauz3HandedKey>
}

const MAX_LINE_BYTES = 4_096
const DEFAULT_TIMEOUT_MS = 180_000
const LOOPBACK_ORIGIN = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d{1,5}$/

/**
 * A private FIFO through which clauz3 hands main its approver key. Main opens the read end before
 * the launch, so the key never travels through env, argv, a file or the pty. A pipe write this
 * small is atomic and reaches exactly one reader: if main reads the line, no other process has
 * the key. If it does not arrive, `received` rejects and Orca never registers the session.
 */
export async function openClauz3KeyPipe(
  options: { timeoutMs?: number; parentDir?: string } = {}
): Promise<Clauz3KeyPipe> {
  // mkdtemp creates the directory 0700; the FIFO inside is 0600.
  const dir = await mkdtemp(join(options.parentDir ?? tmpdir(), 'orca-clauz3-'))
  const path = join(dir, 'approver-key')
  const made = await runProcess({ program: 'mkfifo', args: ['-m', '600', path], timeoutMs: 5_000 })
  if (made.code !== 0) {
    await rm(dir, { recursive: true, force: true })
    throw new Error('could not create the clauz3 approver-key pipe')
  }
  // Sync on purpose: O_NONBLOCK opens of a FIFO return at once, and net.Socket needs a raw fd.
  const readFd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK)
  // Main's own idle writer keeps the read end from seeing end-of-file before clauz3 opens it.
  const keepOpenFd = openSync(path, constants.O_WRONLY | constants.O_NONBLOCK)
  const reader = new Socket({ fd: readFd, readable: true, writable: false })
  const received = new Promise<Clauz3HandedKey>((resolve, reject) => {
    let buffered = ''
    const finish = (outcome: () => void): void => {
      clearTimeout(timer)
      reader.removeAllListeners('data')
      reader.destroy()
      closeSync(keepOpenFd)
      void rm(dir, { recursive: true, force: true }).finally(outcome)
    }
    const timer = setTimeout(
      () => finish(() => reject(new Error('clauz3 did not hand over its approver key'))),
      options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    )
    timer.unref?.()
    reader.on('error', (error) => finish(() => reject(error)))
    reader.on('data', (chunk: Buffer) => {
      buffered += chunk.toString('utf8')
      const newline = buffered.indexOf('\n')
      if (newline === -1 && buffered.length <= MAX_LINE_BYTES) {
        return
      }
      const line = newline === -1 ? '' : buffered.slice(0, newline)
      const parsed = parseHandedKey(line)
      finish(() =>
        parsed ? resolve(parsed) : reject(new Error('clauz3 handed over a malformed key line'))
      )
    })
  })
  return { path, received }
}

/** The handed key, or null unless it is a key for a loopback approval service. */
export function parseHandedKey(line: string): Clauz3HandedKey | null {
  if (!line.startsWith('{')) {
    return null
  }
  let record: unknown
  try {
    record = JSON.parse(line)
  } catch {
    // Untrusted bytes from the pipe: a line that is not JSON is simply not a key.
    return null
  }
  if (record === null || typeof record !== 'object') {
    return null
  }
  const origin = 'origin' in record ? record.origin : undefined
  const key = 'key' in record ? record.key : undefined
  return typeof origin === 'string' &&
    LOOPBACK_ORIGIN.test(origin) &&
    typeof key === 'string' &&
    key.length > 0
    ? { origin, key }
    : null
}
