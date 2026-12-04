import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prepareRestrictedAgentShim, restrictedAgentShimScript } from './clauz3-agent-shim'

// A restricted terminal worker: clauz3 (the trusted runner) and the agent share the pty's env.
// The shim is the `claude` clauz3 starts; the fake Claude behind it reports what it got.
describe.skipIf(process.platform === 'win32')('the restricted agent shim', () => {
  let root: string
  let home: string
  let userData: string
  let worktree: string
  let bin: string
  let shimDir: string

  beforeAll(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'cz3-shim-')))
    home = join(root, 'home')
    userData = join(root, 'orca-profile')
    worktree = join(root, 'worktree')
    bin = join(root, 'bin')
    for (const dir of [home, join(home, '.config', 'gh'), userData, worktree, bin]) {
      mkdirSync(dir, { recursive: true })
    }
    writeFileSync(join(userData, 'orca-runtime.json'), '{"authToken":"owner-secret"}')
    writeFileSync(join(home, '.config', 'gh', 'hosts.yml'), 'oauth_token: gho_secret')
    // The fake Claude: its arguments, its environment's names, and what it could read.
    writeFileSync(
      join(bin, 'claude'),
      `#!/bin/sh
echo "args: $*"
env | sed -n 's/^\\([A-Za-z_][A-Za-z0-9_]*\\)=.*/name: \\1/p'
echo "path: $PATH"
cat "${join(userData, 'orca-runtime.json')}" >/dev/null 2>&1 && echo 'token: read' || echo 'token: denied'
cat "${join(home, '.config', 'gh', 'hosts.yml')}" >/dev/null 2>&1 && echo 'gh: read' || echo 'gh: denied'
`,
      { mode: 0o755 }
    )
    shimDir = (
      await prepareRestrictedAgentShim({
        root: join(userData, 'clauz3'),
        cwd: worktree,
        env: { HOME: home, ORCA_USER_DATA_PATH: userData, CLAUDE_CONFIG_DIR: join(home, '.claude') }
      })
    ).dir
  })

  afterAll(() => {
    rmSync(root, { recursive: true, force: true })
  })

  function runAsClauz3(): string {
    const result = spawnSync('/bin/sh', ['-c', 'claude --print "two words"'], {
      cwd: worktree,
      encoding: 'utf8',
      env: {
        HOME: home,
        PATH: `${shimDir}:${bin}:/usr/bin:/bin`,
        ORCA_USER_DATA_PATH: userData,
        ORCA_CLI_COMMAND: '/orca/bin/orca',
        ORCA_AGENT_SESSION_ID: 'worker-1',
        ORCA_TERMINAL_HANDLE: 'term_1',
        ORCA_AGENT_SESSION_SPAWN_TOKEN: 'liveness',
        GH_TOKEN: 'ghp_secret',
        CLAUZ3_BOT_SLACK_TOKEN: 'xoxb-secret',
        CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-model',
        SSH_AUTH_SOCK: '/tmp/agent.sock',
        PERSONAL_GH_PAT: 'ghp_personal',
        LANG: 'en_US.UTF-8',
        // A multi-line value whose second line looks like a variable.
        NOTES: 'first line\nFAKE_TOKEN=not-a-variable'
      }
    })
    expect(result.stderr).toBe('')
    return result.stdout
  }

  it('starts the real Claude with its arguments and without the shim on PATH', () => {
    const out = runAsClauz3()
    expect(out).toContain('args: --print two words')
    expect(out).toContain(`path: ${bin}:/usr/bin:/bin`)
  })

  it("drops the host's credentials and keeps the model's sign-in", () => {
    const names = runAsClauz3()
      .split('\n')
      .filter((line) => line.startsWith('name: '))
      .map((line) => line.slice('name: '.length))
    for (const stripped of [
      'ORCA_USER_DATA_PATH',
      'ORCA_CLI_COMMAND',
      'ORCA_AGENT_SESSION_ID',
      'ORCA_TERMINAL_HANDLE',
      'GH_TOKEN',
      'CLAUZ3_BOT_SLACK_TOKEN',
      'SSH_AUTH_SOCK',
      'PERSONAL_GH_PAT',
      // Not on the allow-list; its second line, which looks like a variable, broke nothing.
      'NOTES'
    ]) {
      expect(names).not.toContain(stripped)
    }
    for (const kept of [
      'CLAUDE_CODE_OAUTH_TOKEN',
      'ORCA_AGENT_SESSION_SPAWN_TOKEN',
      'HOME',
      'LANG'
    ]) {
      expect(names).toContain(kept)
    }
  })

  it.runIf(process.platform === 'darwin')(
    'runs Claude under the sandbox: no Orca token, no gh token',
    () => {
      const out = runAsClauz3()
      expect(out).toContain('token: denied')
      expect(out).toContain('gh: denied')
      expect(readFileSync(join(shimDir, 'profile.sb'), 'utf8')).toContain(userData)
    }
  )

  it('without a profile, execs Claude directly', () => {
    const script = restrictedAgentShimScript(null)
    expect(script).not.toContain('sandbox-exec')
    expect(script).toContain('exec /usr/bin/env $unset_args "$real" "$@"')
  })
})
