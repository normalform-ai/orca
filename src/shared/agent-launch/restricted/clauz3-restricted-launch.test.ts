import { describe, expect, it } from 'vitest'
import {
  agentSessionMode,
  CLAUZ3_WORKER_POLICY,
  toClauz3RestrictedCommand
} from './clauz3-restricted-launch'
import {
  applyRestrictedSessionMode,
  type RestrictedSessionLaunchDeps
} from '../../../main/ipc/pty/spawn/spawn-restricted-session-mode'

const START = `clauz3 start claude --policy ${CLAUZ3_WORKER_POLICY}`

describe('toClauz3RestrictedCommand', () => {
  it.each([
    ['claude', START],
    ["claude --model opus -- 'hi there'", `${START} --model opus --prompt 'hi there'`],
    ['claude --model=sonnet', `${START} --model sonnet`],
    ["claude --prefill 'draft it'", `${START} --prompt 'draft it'`],
    [
      'claude --permission-mode acceptEdits --settings \'{"a":1}\' --dangerously-skip-permissions -- go',
      `${START} --prompt go`
    ],
    ["FOO='a b' claude", `FOO='a b' ${START}`],
    // Upstream's executable finder reads env's options; the prefix stays on the trusted clauz3 side.
    ['env -u CLAUDECODE claude', `env -u CLAUDECODE ${START}`],
    ['/opt/bin/claude -- "it\'s"', `${START} --prompt 'it'"'"'s'`]
  ])('%s', (input, expected) => {
    const result = toClauz3RestrictedCommand(input, 'posix')
    expect(result.ok && result.command).toBe(expected)
  })

  it('reports dropped flags', () => {
    const result = toClauz3RestrictedCommand(
      'claude --permission-mode plan --session-id abc --verbose',
      'posix'
    )
    expect(result.ok && result.dropped).toEqual(['--permission-mode', '--session-id', '--verbose'])
  })

  it.each([
    ['claude --resume abc', /clauz3 resume/],
    ['claude -c', /clauz3 resume/],
    ['unset X; claude', /does not start claude/],
    ['claude && rm -rf x', /compound/],
    ['codex', /does not start claude/]
  ])('refuses %s', (input, error) => {
    const result = toClauz3RestrictedCommand(input, 'posix')
    expect(result.ok).toBe(false)
    expect(!result.ok && result.error).toMatch(error)
  })

  it('starts a pinned clauz3 build', () => {
    const result = toClauz3RestrictedCommand('claude', 'posix', '/opt/clauz3-pr/.venv/bin/clauz3')
    expect(result.ok && result.command).toBe(
      `/opt/clauz3-pr/.venv/bin/clauz3 start claude --policy ${CLAUZ3_WORKER_POLICY}`
    )
  })

  it('refuses Windows shells', () => {
    expect(toClauz3RestrictedCommand('claude', 'powershell').ok).toBe(false)
  })
})

describe('applyRestrictedSessionMode', () => {
  const restricted = { agentSessionModes: { claude: 'clauz3-restricted' as const } }
  const KEY = 'handed-approver-key'
  const PIPE = "3>'/private/tmp/orca-clauz3-x/approver-key'"
  const HANDOFF = '--no-browser --approver-key-fd 3 --bridge-outside-agent'
  // The agent's `claude` is Orca's shim, which drops the host's credentials (clauz3-agent-shim).
  const SHIM = `PATH='/orca/clauz3/agent-shims/s1':"$PATH"`

  function recordingDeps(handed: Promise<{ origin: string; key: string }>) {
    const registered: unknown[] = []
    const failures: unknown[] = []
    const deps: RestrictedSessionLaunchDeps = {
      prepareHandoff: async (args, agent) => ({
        startArgs: ['--no-browser', '--approver-key-fd', '3'],
        redirect: PIPE,
        registration: handed.then(({ origin, key }) => ({
          origin,
          decisionToken: key,
          worktreeId: args.worktreeId ?? null,
          paneKey: null,
          agent
        }))
      }),
      registerSession: (registration) => registered.push(registration),
      reportHandoffFailure: (error) => failures.push(error),
      prepareAgentShim: async () => ({ dir: '/orca/clauz3/agent-shims/s1' })
    }
    return { deps, registered, failures }
  }

  it('defaults to native', async () => {
    expect(agentSessionMode(undefined, 'claude')).toBe('native')
    const args = { launchAgent: 'claude' as const, command: 'claude' }
    expect(await applyRestrictedSessionMode(args, undefined, 'darwin')).toBe(args)
    expect(await applyRestrictedSessionMode(args, { agentSessionModes: {} }, 'darwin')).toBe(args)
  })

  it('wraps a restricted agent; the key arrives only through the pipe, never in env or argv', async () => {
    const { deps, registered } = recordingDeps(
      Promise.resolve({ origin: 'http://127.0.0.1:41234', key: KEY })
    )
    const args = {
      launchAgent: 'claude' as const,
      command: 'claude -- task',
      worktreeId: 'w',
      env: { ORCA_PANE_KEY: 'k' }
    }
    const wrapped = await applyRestrictedSessionMode(args, restricted, 'darwin', deps)
    expect(wrapped).toEqual({
      launchAgent: 'claude',
      command: `${SHIM} ${START} ${HANDOFF} --prompt task ${PIPE}`,
      worktreeId: 'w',
      env: { ORCA_PANE_KEY: 'k' }
    })
    expect(JSON.stringify(wrapped)).not.toContain(KEY)
    await Promise.resolve()
    await Promise.resolve()
    expect(registered).toEqual([
      {
        origin: 'http://127.0.0.1:41234',
        decisionToken: KEY,
        worktreeId: 'w',
        paneKey: null,
        agent: 'claude'
      }
    ])
  })

  it('uses the pinned clauz3 command setting', async () => {
    const { deps } = recordingDeps(new Promise(() => {}))
    const args = { launchAgent: 'claude' as const, command: 'claude' }
    const pinned = { ...restricted, clauz3Command: '/pin/clauz3' }
    expect((await applyRestrictedSessionMode(args, pinned, 'darwin', deps)).command).toBe(
      `${SHIM} /pin/clauz3 start claude --policy ${CLAUZ3_WORKER_POLICY} ${HANDOFF} ${PIPE}`
    )
  })

  it('registers nothing when the key never arrives', async () => {
    const { deps, registered, failures } = recordingDeps(
      Promise.reject(new Error('clauz3 did not hand over its approver key'))
    )
    await applyRestrictedSessionMode(
      { launchAgent: 'claude', command: 'claude' },
      restricted,
      'darwin',
      deps
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(registered).toHaveLength(0)
    expect(failures).toHaveLength(1)
  })

  it('leaves plain shells alone', async () => {
    const args = { command: 'ls' }
    expect(await applyRestrictedSessionMode(args, restricted, 'darwin')).toBe(args)
  })

  it('fails closed for unsupported agents and lines, registering nothing', async () => {
    const { deps, registered } = recordingDeps(new Promise(() => {}))
    await expect(
      applyRestrictedSessionMode(
        { launchAgent: 'codex', command: 'codex' },
        { agentSessionModes: { codex: 'clauz3-restricted' } },
        'darwin',
        deps
      )
    ).rejects.toThrow(/do not support codex/)
    await expect(
      applyRestrictedSessionMode(
        { launchAgent: 'claude', command: 'claude --resume x' },
        restricted,
        'darwin',
        deps
      )
    ).rejects.toThrow(/refused/)
    // A launch that waits for the setup script carries its agent's command in its env.
    await expect(
      applyRestrictedSessionMode(
        {
          command: `bash -c 'eval "$ORCA_SEQUENCED_STARTUP_SCRIPT"'`,
          env: { ORCA_SEQUENCED_STARTUP_COMMAND: 'claude -- task' }
        },
        restricted,
        'darwin',
        deps
      )
    ).rejects.toThrow(/refused/)
    expect(registered).toHaveLength(0)
  })
})
