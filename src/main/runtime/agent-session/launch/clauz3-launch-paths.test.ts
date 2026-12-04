/**
 * Every way Orca can start Claude, with `agentSessionModes.claude = 'clauz3-restricted'`: each one
 * goes through the restricted `clauz3 start` wrapper (terminals), runs restricted through
 * `agent.session.before` (native chats), or refuses. None may start native Claude. One row per
 * launch path, so a new path added without a decision fails review here.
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
import {
  composeStructuredLaunch,
  type StructuredAgentLaunchPartResolver,
  type StructuredAgentLaunchSources
} from './structured-agent-launch-composition'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { NO_LINKED_SKILLS } from '../../../native-chat/native-chat-skill-roots'
import { CLAUDE_STRUCTURED_AGENT } from '../../../claude/structured/claude-structured-agent-definition'
import { isAgentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { isAgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'

const RESTRICTED = {
  agentSessionModes: { claude: 'clauz3-restricted' as const }
}
const WRAPPED = `PATH='/shim':"$PATH" clauz3 start claude --policy ${CLAUZ3_WORKER_POLICY}`
const PIPE = "3>'/private/tmp/orca-clauz3-x/approver-key'"
// The approver-key handoff, faked: no FIFO, and a key that never arrives registers nothing.
const HANDOFF: RestrictedSessionLaunchDeps = {
  prepareHandoff: async () => ({
    startArgs: ['--no-browser', '--approver-key-fd', '3'],
    redirect: PIPE,
    registration: new Promise(() => {})
  }),
  registerSession: () => {},
  reportHandoffFailure: () => {},
  prepareAgentShim: async () => ({ dir: '/shim' })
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
    expect(result.command).toBe(
      `${WRAPPED} --no-browser --approver-key-fd 3 --bridge-outside-agent --prompt hi ${PIPE}`
    )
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

// Claude's native chat runs restricted through `agent.session.before`; any other restricted agent
// still has no structured restriction, so it keeps phase 1's terminal fallback and refusals.
const CODEX_RESTRICTED = {
  agentSessionModes: { codex: 'clauz3-restricted' as const }
}

describe('routing: a restricted Claude keeps chat; other restricted agents fall back to the terminal', () => {
  it.each([
    [
      'default surface chat (worker-start, new tab, bots picker)',
      { agentDefaultSurface: 'chat' as const }
    ],
    ['explicit per-agent chat choice', { nativeChatProviders: { claude: true, codex: true } }]
  ])('%s', (_path, settings) => {
    expect(nativeChatPreferenceFor({ ...settings, ...RESTRICTED }, 'claude')).toBe(true)
    expect(nativeChatPreferenceFor({ ...settings, ...CODEX_RESTRICTED }, 'codex')).toBe(false)
  })

  it("a paired client's chat default keeps the host's session modes", () => {
    const runtime = {
      requireStore: () => ({ getSettings: () => CODEX_RESTRICTED })
    }
    const settings = readAgentLaunchModeSettings(runtime, {
      agent: 'codex',
      nativeChatDefault: true
    })
    expect(nativeChatPreferenceFor(settings, 'codex')).toBe(false)
  })
})

describe('launch-mode settlement (orca agent launch, new tab, worker-start)', () => {
  const runtime = {
    requireStore: () => ({ getSettings: () => CODEX_RESTRICTED }),
    getStructuredAgentSessionCreateSupport: vi.fn()
  }
  const place = { worktreeId: 'w1' }
  const structured = (reason: 'requested' | 'user_default') => ({
    mode: 'structured' as const,
    preferred: 'structured' as const,
    reason,
    detail: ''
  })

  it('an explicit chat request for a restricted non-Claude agent is refused before any effect', async () => {
    await expect(
      resolveAgentLaunchModeOnHost(runtime, structured('requested'), place, 'codex', undefined, {
        phase: 'before-effects',
        agent: 'codex'
      })
    ).rejects.toThrow(/restricted clauz3 session/)
    expect(runtime.getStructuredAgentSessionCreateSupport).not.toHaveBeenCalled()
  })

  it('its chat default settles on the terminal agent', async () => {
    const receipt = await resolveAgentLaunchModeOnHost(
      runtime,
      structured('user_default'),
      place,
      'codex'
    )
    expect(receipt.mode).toBe('terminal')
    expect(receipt.detail).toMatch(/restricted clauz3 session/)
  })
})

const IDENTITY = {
  sessionId: 's1',
  workspaceId: 'bot-home',
  hostId: 'local',
  agent: 'claude' as const,
  providerHandle: null
}

function claudeLaunch(
  sources: Partial<StructuredAgentLaunchSources>,
  part: StructuredAgentLaunchPartResolver<{ options: string }>
) {
  const record = agentSessionRecordFixture({
    sessionId: 's1',
    location: { workspaceId: 'bot-home' }
  })
  return composeStructuredLaunch(
    CLAUDE_STRUCTURED_AGENT,
    {
      store: {
        selectWritableRecord: () => ({ kind: 'writable', record }),
        requireWritableRecord: () => record,
        pinLaunchDirectory: async () => record
      },
      resolveWorkspacePath: async (id) => `/bots/${id}`,
      resolveBaseEnvironment: async () => ({}),
      resolveAgentEnvironment: async () => ({}),
      resolveSessionModes: () => RESTRICTED,
      ...sources
    },
    part
  )({ identity: IDENTITY, spawnToken: 'token' })
}

const RESTRICTION = {
  mode: 'clauz3-restricted' as const,
  botId: 'bot_1',
  policyPath: '/data/clauz3/bots/bot_1/policy.json'
}

describe('structured (native chat) launch paths go through agent.session.before', () => {
  // Structured tabs, `orca agent launch --surface chat`, orchestration structured workers, bot
  // chats and background chats all create through prepareStructuredAgentSessionCreateForWorktree.
  it('create admits a restricted Claude and refuses any other restricted agent', () => {
    expect(() => assertStructuredCreateAllowed(RESTRICTED, 'claude')).not.toThrow()
    let caught: unknown
    try {
      assertStructuredCreateAllowed(CODEX_RESTRICTED, 'codex')
    } catch (error) {
      caught = error
    }
    expect(isAgentSessionRefusalError(caught) && caught.refusal.code).toBe(
      'structured_agent_session_unsupported'
    )
    expect(isAgentSessionRefusalError(caught) && caught.refusal.message).toMatch(
      /restrict only Claude chats/
    )
  })

  it('without agent.session.before, a restricted Claude spawn refuses before any process', async () => {
    const part = vi.fn()
    const started = claudeLaunch({}, part)
    await expect(started).rejects.toSatisfy(isAgentSessionPreSpawnError)
    await expect(started).rejects.toThrow(/restricted clauz3 session/)
    expect(part).not.toHaveBeenCalled()
  })

  it('a refusal from agent.session.before is a pre-spawn error; the part never runs', async () => {
    const part = vi.fn()
    const started = claudeLaunch(
      {
        sessionBefore: async () => ({
          kind: 'refuse',
          reason: 'Look around is refused'
        })
      },
      part
    )
    await expect(started).rejects.toSatisfy(isAgentSessionPreSpawnError)
    await expect(started).rejects.toThrow(/Look around is refused/)
    expect(part).not.toHaveBeenCalled()
  })

  it('a restricted start hands the part the restriction and none of Orca’s own tools', async () => {
    const resolveToolServers = vi.fn()
    const resolveLinkedSkills = vi.fn()
    const prepareVisuals = vi.fn()
    const launch = await claudeLaunch(
      {
        sessionBefore: async () => ({ kind: 'restricted', restriction: RESTRICTION }),
        resolveToolServers,
        resolveLinkedSkills,
        prepareVisuals
      },
      async (basis) => {
        expect(basis.restriction).toEqual(RESTRICTION)
        expect((await basis.toolServers(true)).servers).toEqual([])
        expect(await basis.linkedSkills()).toEqual(NO_LINKED_SKILLS)
        expect(await basis.visuals()).toBeNull()
        return {
          launch: { options: 'clauz3 only' },
          env: {},
          inheritedEnvToDelete: [],
          restricted: true
        }
      }
    )
    expect(launch.options).toBe('clauz3 only')
    expect(resolveToolServers).not.toHaveBeenCalled()
    expect(resolveLinkedSkills).not.toHaveBeenCalled()
    expect(prepareVisuals).not.toHaveBeenCalled()
  })

  it('a part that does not apply the restriction is refused (fails closed)', async () => {
    const started = claudeLaunch(
      {
        sessionBefore: async () => ({ kind: 'restricted', restriction: RESTRICTION })
      },
      async () => ({
        launch: { options: 'native' },
        env: {},
        inheritedEnvToDelete: []
      })
    )
    await expect(started).rejects.toSatisfy(isAgentSessionPreSpawnError)
    await expect(started).rejects.toThrow(/can't run as a restricted clauz3 session yet/)
  })

  it('a native decision launches as before', async () => {
    const launch = await claudeLaunch(
      { sessionBefore: async () => ({ kind: 'native' }) },
      async (basis) => {
        expect(basis.restriction).toBeNull()
        return {
          launch: { options: 'native' },
          env: {},
          inheritedEnvToDelete: []
        }
      }
    )
    expect(launch.options).toBe('native')
  })

  it('spawn gate allows unrestricted agents', () => {
    expect(() => assertStructuredSpawnAllowed(RESTRICTED, 'codex')).not.toThrow()
    expect(() => assertStructuredSpawnAllowed(undefined, 'claude')).not.toThrow()
    expect(() => assertStructuredSpawnAllowed(RESTRICTED, 'claude', true)).not.toThrow()
    expect(() => assertStructuredSpawnAllowed(RESTRICTED, 'claude')).toThrow()
  })
})
