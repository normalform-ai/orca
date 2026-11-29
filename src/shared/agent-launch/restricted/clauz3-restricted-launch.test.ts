import { describe, expect, it } from 'vitest'
import {
  agentSessionMode,
  CLAUZ3_WORKER_POLICY,
  toClauz3RestrictedCommand
} from './clauz3-restricted-launch'
import { applyRestrictedSessionMode } from '../../../main/ipc/pty/spawn/spawn-restricted-session-mode'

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
    ['env -u CLAUDECODE claude', /does not start claude/],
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

  it('defaults to native', () => {
    expect(agentSessionMode(undefined, 'claude')).toBe('native')
    const args = { launchAgent: 'claude' as const, command: 'claude' }
    expect(applyRestrictedSessionMode(args, undefined, 'darwin')).toBe(args)
    expect(applyRestrictedSessionMode(args, { agentSessionModes: {} }, 'darwin')).toBe(args)
  })

  it('wraps a restricted agent', () => {
    const args = { launchAgent: 'claude' as const, command: 'claude -- task', worktreeId: 'w' }
    expect(applyRestrictedSessionMode(args, restricted, 'darwin')).toEqual({
      launchAgent: 'claude',
      command: `${START} --prompt task`,
      worktreeId: 'w'
    })
  })

  it('uses the pinned clauz3 command setting', () => {
    const args = { launchAgent: 'claude' as const, command: 'claude' }
    const pinned = { ...restricted, clauz3Command: '/pin/clauz3' }
    expect(applyRestrictedSessionMode(args, pinned, 'darwin').command).toBe(
      `/pin/clauz3 start claude --policy ${CLAUZ3_WORKER_POLICY}`
    )
  })

  it('leaves plain shells alone', () => {
    const args = { command: 'ls' }
    expect(applyRestrictedSessionMode(args, restricted, 'darwin')).toBe(args)
  })

  it('fails closed for unsupported agents and lines', () => {
    expect(() =>
      applyRestrictedSessionMode(
        { launchAgent: 'codex', command: 'codex' },
        { agentSessionModes: { codex: 'clauz3-restricted' } },
        'darwin'
      )
    ).toThrow(/do not support codex/)
    expect(() =>
      applyRestrictedSessionMode(
        { launchAgent: 'claude', command: 'claude --resume x' },
        restricted,
        'darwin'
      )
    ).toThrow(/refused/)
  })
})
