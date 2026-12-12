import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  SANDBOX_EXEC,
  agentSandboxProfile,
  sandboxedProcess,
  type AgentSandboxPaths
} from './clauz3-agent-sandbox'

const PATHS: AgentSandboxPaths = {
  home: '/Users/me',
  orcaUserData: ['/Users/me/Library/Application Support/orca'],
  clauz3Credentials: '/Users/me/.local/share/clauz3/credentials.json',
  cwd: '/Users/me/Library/Application Support/orca/bots/dev',
  claudeConfigDir: '/Users/me/Library/Application Support/orca/claude-profiles/p/home'
}

describe('agentSandboxProfile', () => {
  it("denies Orca's profiles, sockets and the user's credential files, then allows the chat's own", () => {
    const profile = agentSandboxProfile(PATHS)
    const lines = profile.split('\n')
    expect(lines[0]).toBe('(version 1)')
    expect(lines[2]).toContain('(deny file-read* file-write* ')
    for (const denied of [
      '(subpath "/Users/me/Library/Application Support/orca")',
      '(regex "^\\\\/Users\\\\/me\\\\/Library\\\\/Application Support\\\\/orca")',
      '(literal "/Users/me/.local/share/clauz3/credentials.json")',
      '(subpath "/Users/me/.config/gh")',
      '(subpath "/Users/me/.ssh")'
    ]) {
      expect(lines[2]).toContain(denied)
    }
    expect(lines[4]).toContain('(remote unix-socket (regex "^/(private/)?tmp/\\\\.orca-daemon-"))')
    // Later rules win: the bot's folder and Claude's config are allowed again, after the denials.
    expect(lines.at(-2)).toBe(`(allow file-read* (subpath "${PATHS.cwd}"))`)
    expect(lines.at(-1)).toBe(`(allow file-read* file-write* (subpath "${PATHS.claudeConfigDir}"))`)
  })

  it('never allows again a folder that holds a denied one', () => {
    expect(agentSandboxProfile({ ...PATHS, cwd: '/Users/me' })).not.toContain(
      '(allow file-read* (subpath "/Users/me"))'
    )
  })

  it('runs the process itself under sandbox-exec', () => {
    expect(sandboxedProcess('/bin/claude', ['--print'], '(version 1)')).toEqual({
      command: SANDBOX_EXEC,
      args: ['-p', '(version 1)', '/bin/claude', '--print']
    })
  })
})

// The boundary itself, on a scratch Orca profile: what a restricted agent's process (or anything it
// starts) can and can't reach.
describe.runIf(process.platform === 'darwin')('the sandbox on this Mac', () => {
  let root: string
  let paths: AgentSandboxPaths
  const servers: Server[] = []
  // Orca's runtime socket lives in the profile, or in a short /tmp folder when that path is long.
  let profileSocket: string
  let shortSocket: string

  beforeAll(async () => {
    // Short paths: a socket's path must fit sun_path.
    root = realpathSync(mkdtempSync('/tmp/cz3-'))
    const userData = join(root, 'u')
    const bot = join(userData, 'bots', 'dev')
    const config = join(userData, 'claude-profiles', 'p', 'home')
    for (const dir of [bot, config, join(root, 'home', '.config', 'gh')]) {
      mkdirSync(dir, { recursive: true })
    }
    writeFileSync(join(userData, 'orca-runtime.json'), '{"authToken":"owner-secret"}')
    writeFileSync(join(root, 'home', '.config', 'gh', 'hosts.yml'), 'oauth_token: gho_secret')
    writeFileSync(join(bot, 'MEMORY.md'), 'Rule: never push')
    profileSocket = join(userData, 'o.sock')
    shortSocket = join(realpathSync(mkdtempSync('/tmp/.orca-daemon-cz3')), 'o.sock')
    for (const path of [profileSocket, shortSocket]) {
      const server = createServer((socket) => socket.end('hello'))
      servers.push(server)
      await new Promise<void>((resolve) => server.listen(path, resolve))
    }
    paths = {
      home: join(root, 'home'),
      orcaUserData: [userData],
      clauz3Credentials: join(root, 'home', '.local', 'share', 'clauz3', 'credentials.json'),
      cwd: bot,
      claudeConfigDir: config
    }
  })

  afterAll(() => {
    for (const server of servers) {
      server.close()
    }
    rmSync(root, { recursive: true, force: true })
    if (shortSocket) {
      rmSync(join(shortSocket, '..'), { recursive: true, force: true })
    }
  })

  function sandboxed(script: string): string {
    const { command, args } = sandboxedProcess(
      process.execPath,
      ['-e', script],
      agentSandboxProfile(paths)
    )
    const result = spawnSync(command, args, {
      cwd: paths.cwd,
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', ELECTRON_RUN_AS_NODE: '1' }
    })
    expect(result.stderr).toBe('')
    return result.stdout.trim()
  }

  const attempt = (expression: string): string =>
    `try { ${expression}; console.log('allowed') } catch (error) { console.log(error.code) }`

  it("can't read Orca's runtime token or list the profile", () => {
    const userData = paths.orcaUserData[0]
    expect(
      sandboxed(
        attempt(
          `require('fs').readFileSync(${JSON.stringify(join(userData, 'orca-runtime.json'))})`
        )
      )
    ).toBe('EPERM')
    expect(sandboxed(attempt(`require('fs').readdirSync(${JSON.stringify(userData)})`))).toBe(
      'EPERM'
    )
  })

  it("can't read gh's token file", () => {
    const hosts = join(paths.home, '.config', 'gh', 'hosts.yml')
    expect(sandboxed(attempt(`require('fs').readFileSync(${JSON.stringify(hosts)})`))).toBe('EPERM')
  })

  const connect = (
    path: string
  ): string => `const s = require('net').connect(${JSON.stringify(path)});
      s.on('connect', () => { console.log('allowed'); s.destroy() });
      s.on('error', (error) => console.log(error.code))`

  it.each([
    ['in the profile', () => profileSocket],
    ['in the short /tmp folder', () => shortSocket]
  ])("can't connect to the runtime's socket %s", (_where, path) => {
    expect(sandboxed(connect(path()))).toBe('EPERM')
    // Outside the sandbox the same connection is answered: the denial is the sandbox's.
    expect(
      execFileSync(process.execPath, ['-e', connect(path())], {
        encoding: 'utf8',
        env: { ELECTRON_RUN_AS_NODE: '1' }
      }).trim()
    ).toBe('allowed')
  })

  it("still reads its own folder and writes Claude's config", () => {
    expect(sandboxed(attempt(`require('fs').readFileSync('MEMORY.md')`))).toBe('allowed')
    expect(sandboxed(`console.log(process.cwd() === ${JSON.stringify(paths.cwd)})`)).toBe('true')
    const transcript = join(paths.claudeConfigDir, 'projects.jsonl')
    expect(
      sandboxed(attempt(`require('fs').writeFileSync(${JSON.stringify(transcript)}, '{}')`))
    ).toBe('allowed')
  })

  it("can't write into its own folder (a bot's policy or clauz3 profile lives there)", () => {
    expect(sandboxed(attempt(`require('fs').writeFileSync('x.txt', 'x')`))).toBe('EPERM')
  })
})
