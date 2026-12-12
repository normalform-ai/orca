import { describe, expect, it, vi } from 'vitest'
import type { ClaudeStructuredLaunch } from '../claude/structured/launch/claude-structured-launch-resolution'
import type {
  StructuredAgentLaunchBasis,
  StructuredAgentLaunchPart
} from '../runtime/agent-session/launch/structured-agent-launch-composition'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import { restrictedClaudeLaunchPart } from './clauz3-claude-restricted-part'

const RESTRICTION = {
  mode: 'clauz3-restricted' as const,
  botId: 'bot_1',
  policyPath: '/policy.json'
}
const IDENTITY = {
  sessionId: 's1',
  workspaceId: 'bot-home',
  hostId: 'local',
  agent: 'claude' as const,
  providerHandle: null
}

function basisWith(restriction: typeof RESTRICTION | null): StructuredAgentLaunchBasis {
  const partial: Pick<StructuredAgentLaunchBasis, 'record' | 'launchDirectory' | 'restriction'> = {
    record: agentSessionRecordFixture({ sessionId: 's1', location: { workspaceId: 'bot-home' } }),
    launchDirectory: async () => '/bots/dev',
    restriction
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wrapper reads only these three members.
  return partial as StructuredAgentLaunchBasis
}

const native: StructuredAgentLaunchPart<ClaudeStructuredLaunch> = {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wrapper reads only `options`.
  launch: { options: { permissionMode: 'default' } } as ClaudeStructuredLaunch,
  env: { PATH: '/bin' },
  inheritedEnvToDelete: []
}

describe('restrictedClaudeLaunchPart', () => {
  it('passes a native start through untouched', async () => {
    const restrict = vi.fn()
    const part = restrictedClaudeLaunchPart(async () => native, restrict)
    expect(await part(basisWith(null), IDENTITY)).toBe(native)
    expect(restrict).not.toHaveBeenCalled()
  })

  it('restricts a restricted start and marks it applied', async () => {
    const restrict = vi.fn(async () => ({
      options: { permissionMode: 'dontAsk' as const, tools: [] },
      env: { PATH: '/bin', ENABLE_CLAUDEAI_MCP_SERVERS: 'false' }
    }))
    const sandbox = vi.fn(async () => '(version 1)')
    const part = restrictedClaudeLaunchPart(async () => native, restrict, sandbox)
    const result = await part(basisWith(RESTRICTION), IDENTITY)
    expect(result.restricted).toBe(true)
    expect(result.launch.options).toEqual({ permissionMode: 'dontAsk', tools: [] })
    // The child is spawned without the host's credentials, under the sandbox profile.
    expect(result.launch.restricted).toEqual({ sandboxProfile: '(version 1)' })
    expect(sandbox).toHaveBeenCalledWith({
      cwd: '/bots/dev',
      claudeConfigDir: native.launch.claudeConfigDir,
      env: native.env
    })
    // Never relayed to the terminal daemon, whose environment it would inherit.
    expect(result.launch.appBoundGrants).toBe(true)
    expect(result.env).toEqual({ PATH: '/bin', ENABLE_CLAUDEAI_MCP_SERVERS: 'false' })
    expect(restrict).toHaveBeenCalledWith({
      restriction: RESTRICTION,
      sessionId: 's1',
      workspaceId: 'bot-home',
      cwd: '/bots/dev',
      env: { PATH: '/bin' },
      options: { permissionMode: 'default' }
    })
  })

  it('without a restrictor, leaves the start unmarked so the composition refuses it', async () => {
    const part = restrictedClaudeLaunchPart(async () => native, undefined)
    expect((await part(basisWith(RESTRICTION), IDENTITY)).restricted).toBeUndefined()
  })
})
