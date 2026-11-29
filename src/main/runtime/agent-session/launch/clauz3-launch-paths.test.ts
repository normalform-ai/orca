/**
 * Every way Orca can start Claude, with `agentSessionModes.claude = 'clauz3-restricted'`: each one
 * either goes through the restricted `clauz3 start` wrapper or refuses. None may start native
 * Claude. One row per launch path, so a new path added without a decision fails review here.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  applyRestrictedSessionMode,
  type RestrictedSessionLaunchDeps
} from '../../../ipc/pty/spawn/spawn-restricted-session-mode'
import { CLAUZ3_WORKER_POLICY } from '../../../../shared/agent-launch/restricted/clauz3-restricted-launch'
import { nativeChatPreferenceFor } from '../../../../shared/agent-launch/choices/structured-native-chat-launch-route'
import {
  readAgentLaunchModeSettings,
  resolveAgentLaunchModeOnHost
} from '../../../agent-launch/agent-launch-mode'
import {
  assertStructuredCreateAllowed,
  assertStructuredSpawnAllowed
} from './clauz3-structured-launch-gate'
import { composeStructuredLaunch } from './structured-agent-launch-composition'
import { CLAUDE_STRUCTURED_AGENT } from '../../../claude/structured/claude-structured-agent-definition'
import { isAgentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { isAgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'

const RESTRICTED = { agentSessionModes: { claude: 'clauz3-restricted' as const } }
const WRAPPED = `clauz3 start claude --policy ${CLAUZ3_WORKER_POLICY}`
const PIPE = "3>'/private/tmp/orca-clauz3-x/approver-key'"
// The approver-key handoff, faked: no FIFO, and a key that never arrives registers nothing.
const HANDOFF: RestrictedSessionLaunchDeps = {
  prepareHandoff: async () => ({
    startArgs: ['--no-browser', '--approver-key-fd', '3'],
    redirect: PIPE,
    registration: new Promise(() => {})
  }),
  registerSession: () => {},
  reportHandoffFailure: () => {}
}

describe('terminal (PTY) launch paths are wrapped', () => {
  // Window tabs, `orca terminal create --agent`, automations, orchestration terminal workers and
  // workspace-create agents all reach the pty spawn with `launchAgent` and the agent's command.
  it.each([
    ['new tab / CLI / automation', 'claude'],
    [
      'orchestration terminal worker (argv brief)',
      "claude --dangerously-skip-permissions -- 'brief'"
    ],
    ['draft launch (--prefill)', "claude --prefill 'draft'"]
  ])('%s', async (_path, command) => {
    const result = await applyRestrictedSessionMode(
      { launchAgent: 'claude' as const, command },
      RESTRICTED,
      'darwin',
      HANDOFF
    )
    expect(result.command.startsWith(WRAPPED)).toBe(true)
  })

  it('a spawn that names no agent but runs claude (terminal create --command claude)', async () => {
    const result = await applyRestrictedSessionMode(
      { command: 'claude -- hi' },
      RESTRICTED,
      'darwin',
      HANDOFF
    )
    expect(result.command).toBe(`${WRAPPED} --no-browser --approver-key-fd 3 --prompt hi ${PIPE}`)
  })

  it('a plain shell is left alone', async () => {
    const args = { command: 'zsh -l' }
    expect(await applyRestrictedSessionMode(args, RESTRICTED, 'darwin', HANDOFF)).toBe(args)
  })
})

describe('terminal resume and restore refuse', () => {
  // Cold restore and sleeping-agent wake relaunch `claude --resume <id>` with launchAgent set;
  // that would come back outside clauz3.
  it.each([
    [
      'cold restore / saved resume',
      { launchAgent: 'claude' as const, command: 'claude --resume abc' }
    ],
    ['continue', { launchAgent: 'claude' as const, command: 'claude -c' }],
    ['restore that lost its agent', { command: 'claude --resume abc' }]
  ])('%s', async (_path, args) => {
    await expect(applyRestrictedSessionMode(args, RESTRICTED, 'darwin', HANDOFF)).rejects.toThrow(
      /clauz3 resume/
    )
  })
})

describe('routing: chat defaults fall back to the wrapped terminal agent', () => {
  it.each([
    [
      'default surface chat (worker-start, new tab, bots picker)',
      { agentDefaultSurface: 'chat' as const }
    ],
    ['explicit per-agent chat choice', { nativeChatProviders: { claude: true } }]
  ])('%s', (_path, settings) => {
    expect(nativeChatPreferenceFor(settings, 'claude')).toBe(true)
    expect(nativeChatPreferenceFor({ ...settings, ...RESTRICTED }, 'claude')).toBe(false)
  })

  it('other agents keep their chat preference', () => {
    expect(nativeChatPreferenceFor({ agentDefaultSurface: 'chat', ...RESTRICTED }, 'codex')).toBe(
      true
    )
  })

  it("a paired client's chat default keeps the host's session modes", () => {
    const runtime = { requireStore: () => ({ getSettings: () => RESTRICTED }) }
    const settings = readAgentLaunchModeSettings(runtime, {
      agent: 'claude',
      nativeChatDefault: true
    })
    expect(nativeChatPreferenceFor(settings, 'claude')).toBe(false)
  })
})

describe('launch-mode settlement (orca agent launch, new tab, worker-start)', () => {
  const runtime = {
    requireStore: () => ({ getSettings: () => RESTRICTED }),
    getStructuredAgentSessionCreateSupport: vi.fn()
  }
  const place = { worktreeId: 'w1' }
  const structured = (reason: 'requested' | 'user_default') => ({
    mode: 'structured' as const,
    preferred: 'structured' as const,
    reason,
    detail: ''
  })

  it('an explicit chat request is refused before any effect, naming clauz3', async () => {
    await expect(
      resolveAgentLaunchModeOnHost(runtime, structured('requested'), place, 'claude', undefined, {
        phase: 'before-effects',
        agent: 'claude'
      })
    ).rejects.toThrow(/restricted clauz3 session/)
    expect(runtime.getStructuredAgentSessionCreateSupport).not.toHaveBeenCalled()
  })

  it('a chat default settles on the terminal agent', async () => {
    const receipt = await resolveAgentLaunchModeOnHost(
      runtime,
      structured('user_default'),
      place,
      'claude'
    )
    expect(receipt.mode).toBe('terminal')
    expect(receipt.detail).toMatch(/restricted clauz3 session/)
  })
})

describe('structured (native chat) launch paths refuse', () => {
  // Structured tabs, `orca agent launch --surface chat`, orchestration structured workers, bot
  // chats and background chats all create through prepareStructuredAgentSessionCreateForWorktree.
  it('create refuses with a clear, no-effects refusal', () => {
    let caught: unknown
    try {
      assertStructuredCreateAllowed(RESTRICTED, 'claude')
    } catch (error) {
      caught = error
    }
    expect(isAgentSessionRefusalError(caught) && caught.refusal.code).toBe(
      'structured_agent_session_unsupported'
    )
    expect(isAgentSessionRefusalError(caught) && caught.refusal.message).toMatch(
      /restricted clauz3 session.*terminal agent/
    )
    expect(() => assertStructuredCreateAllowed(RESTRICTED, 'codex')).not.toThrow()
    expect(() => assertStructuredCreateAllowed({}, 'claude')).not.toThrow()
  })

  it('spawn refuses before any process: resume, restore, queued start of an existing chat', async () => {
    const part = vi.fn()
    const resolve = composeStructuredLaunch(
      CLAUDE_STRUCTURED_AGENT,
      {
        store: {
          selectWritableRecord: () => ({ kind: 'missing' }),
          requireWritableRecord: () => {
            throw new Error('unreachable: refused before the record is read')
          },
          pinLaunchDirectory: () => {
            throw new Error('unreachable: refused before the launch directory is pinned')
          }
        },
        resolveWorkspacePath: async (id) => `/repos/${id}`,
        resolveBaseEnvironment: async () => ({}),
        resolveAgentEnvironment: async () => ({}),
        resolveSessionModes: () => RESTRICTED
      },
      part
    )
    const started = resolve({
      identity: {
        sessionId: 's1',
        workspaceId: 'w1',
        hostId: 'local',
        agent: 'claude',
        providerHandle: null
      },
      spawnToken: 'token'
    })
    await expect(started).rejects.toSatisfy(isAgentSessionPreSpawnError)
    await expect(started).rejects.toThrow(/restricted clauz3 session/)
    expect(part).not.toHaveBeenCalled()
  })

  it('spawn gate allows unrestricted agents', () => {
    expect(() => assertStructuredSpawnAllowed(RESTRICTED, 'codex')).not.toThrow()
    expect(() => assertStructuredSpawnAllowed(undefined, 'claude')).not.toThrow()
  })
})
