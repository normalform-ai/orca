import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { quoteStartupArg } from '../../shared/agent-launch/startup/tui-agent-startup-shell'
import { openClauz3KeyPipe, parseHandedKey } from './clauz3-key-pipe'

const KEY = 'approver-key-from-clauz3-0123456789'

/** Stand-in for `clauz3 start … --approver-key-fd 3 3>'<pipe>'`: write one line to fd 3 via sh. */
function launchWriter(pipePath: string, line: string): Promise<number | null> {
  const writer = `process.stdin.on('data', (d) => require('fs').writeSync(3, d))`
  const command = `${quoteStartupArg(process.execPath, 'posix')} -e ${quoteStartupArg(writer, 'posix')} 3>${quoteStartupArg(pipePath, 'posix')}`
  const child = spawn('/bin/sh', ['-c', command], { stdio: ['pipe', 'ignore', 'ignore'] })
  // The key goes to the writer's stdin, as clauz3 holds it in memory: never in this test's argv.
  child.stdin.end(line)
  return new Promise((resolve) => child.on('exit', resolve))
}

describe.skipIf(process.platform === 'win32')('openClauz3KeyPipe', () => {
  let parentDir: string

  beforeEach(async () => {
    parentDir = await mkdtemp(join(tmpdir(), 'clauz3-key-pipe-test-'))
  })
  afterEach(async () => {
    await rm(parentDir, { recursive: true, force: true })
  })

  it('receives the key a launched process writes to fd 3, then removes the pipe', async () => {
    const pipe = await openClauz3KeyPipe({ parentDir })
    expect(pipe.path).not.toContain(KEY)
    const line = JSON.stringify({
      origin: 'http://127.0.0.1:50513',
      key: KEY,
      login_url: `http://127.0.0.1:50513/ui/login?key=${KEY}`
    })
    const [handed, exit] = await Promise.all([pipe.received, launchWriter(pipe.path, `${line}\n`)])
    expect(exit).toBe(0)
    expect(handed).toEqual({ origin: 'http://127.0.0.1:50513', key: KEY })
    expect(existsSync(dirname(pipe.path))).toBe(false)
    expect(await readdir(parentDir)).toEqual([])
  })

  it('rejects, and cleans up, when the key never arrives', async () => {
    const pipe = await openClauz3KeyPipe({ parentDir, timeoutMs: 50 })
    await expect(pipe.received).rejects.toThrow(/did not hand over/)
    expect(existsSync(pipe.path)).toBe(false)
  })

  it('rejects a line that is not a loopback key', async () => {
    const pipe = await openClauz3KeyPipe({ parentDir })
    const line = JSON.stringify({ origin: 'http://attacker.example:80', key: KEY })
    await Promise.all([
      expect(pipe.received).rejects.toThrow(/malformed/),
      launchWriter(pipe.path, `${line}\n`)
    ])
  })
})

describe('parseHandedKey', () => {
  it.each([
    ['not json', null],
    ['{"origin": "http://127.0.0.1:1", "key": ""}', null],
    ['{"origin": "https://127.0.0.1:1", "key": "k"}', null],
    [
      '{"origin": "http://127.0.0.1:8765", "key": "k"}',
      { origin: 'http://127.0.0.1:8765', key: 'k' }
    ],
    ['{"origin": "http://[::1]:8765", "key": "k"}', { origin: 'http://[::1]:8765', key: 'k' }]
  ])('%s', (line, expected) => {
    expect(parseHandedKey(line)).toEqual(expected)
  })
})
