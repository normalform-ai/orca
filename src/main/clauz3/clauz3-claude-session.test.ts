import { describe, expect, it, vi } from 'vitest'
import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk'
import { CLAUDE_STRUCTURED_BASE_OPTIONS } from '../claude/structured/launch/claude-structured-launch-resolution'
import { clauz3ClaudeSessionRestrictor } from './clauz3-claude-session'
import type { Clauz3EmbeddedSession } from './clauz3-embedded-session'
import type { Clauz3Asker } from '../../shared/clauz3/clauz3-asker'

const SPEC = {
  sessionId: 'c3',
  mcpServerName: 'clauz3' as const,
  mcpServer: {
    command: '/venv/bin/python',
    args: ['-m', 'clauz3.sessions.tools', '/bots/dev'],
    env: { CLAUZ3_APPROVAL_TOKEN: 'submission-token-0123' }
  },
  allowedTools: ['mcp__clauz3__run'],
  settings: {},
  cliFlags: [],
  agentEnv: { ENABLE_CLAUDEAI_MCP_SERVERS: 'false' },
  envUnset: { prefixes: ['CLAUZ3_APPROVAL'], names: [] },
  minClaudeVersion: '2.1.283',
  instructions: ''
}

function session(): Clauz3EmbeddedSession {
  return {
    origin: 'http://127.0.0.1:1',
    key: 'decision',
    spec: SPEC,
    stop: vi.fn(),
    exited: new Promise(() => {})
  }
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only placed in options.
const SERVER = { type: 'sdk', name: 'clauz3', instance: {} } as McpSdkServerConfigWithInstance

describe('clauz3ClaudeSessionRestrictor', () => {
  it("starts the bridge with the trusted env and the chat's identity, and a bot's Slack through Orca", async () => {
    const startBridge = vi.fn(async () => ({ server: SERVER, stop: vi.fn() }))
    const restrict = clauz3ClaudeSessionRestrictor({
      clauz3Command: () => '/venv/bin/clauz3',
      start: async () => session(),
      register: () => {},
      startBridge,
      sessionIdentity: (sessionId) => ({ ORCA_AGENT_SESSION_ID: sessionId })
    })
    const result = await restrict({
      restriction: { mode: 'clauz3-restricted', botId: 'bot_1', policyPath: '/policy.json' },
      sessionId: 'chat-1',
      workspaceId: 'bot-home',
      cwd: '/bots/dev',
      env: { PATH: '/usr/bin', GH_TOKEN: 'ghp' },
      options: CLAUDE_STRUCTURED_BASE_OPTIONS
    })
    expect(startBridge).toHaveBeenCalledWith({
      aroundRun: expect.any(Function),
      name: 'clauz3',
      command: '/venv/bin/python',
      args: ['-m', 'clauz3.sessions.tools', '/bots/dev'],
      cwd: '/bots/dev',
      env: {
        ORCA_AGENT_SESSION_ID: 'chat-1',
        CLAUZ3_SLACK_BACKEND: 'orca',
        CLAUZ3_APPROVAL_TOKEN: 'submission-token-0123'
      }
    })
    // Claude gets the in-process server; the bridge's command and token never reach its options.
    expect(result.options.mcpServers).toEqual({ clauz3: SERVER })
    expect(JSON.stringify(result.options)).not.toContain('submission-token-0123')
  })

  type AroundRun = <T>(run: () => Promise<T>) => Promise<T>

  async function beforeRunOf(input: {
    botId: string | null
    botTurnAsker?: (sessionId: string) => Promise<Clauz3Asker | null>
    setAsker?: (asker: Clauz3Asker | null) => Promise<void>
  }): Promise<{
    beforeRun: () => Promise<string>
    aroundRun: AroundRun
    clients: [string, string][]
    awaitingRun: () => boolean
  }> {
    let aroundRun: AroundRun | undefined
    let awaitingRun: (() => boolean) | undefined
    const clients: [string, string][] = []
    const restrict = clauz3ClaudeSessionRestrictor({
      clauz3Command: () => '/venv/bin/clauz3',
      start: async () => session(),
      register: (registration) => {
        awaitingRun = registration.awaitingRun
      },
      startBridge: async (bridge) => {
        aroundRun = bridge.aroundRun
        return { server: SERVER, stop: vi.fn() }
      },
      sessionIdentity: () => ({}),
      ...(input.botTurnAsker ? { botTurnAsker: input.botTurnAsker } : {}),
      serviceClient: (origin, token) => {
        clients.push([origin, token])
        return { setAsker: input.setAsker ?? (async () => {}) }
      }
    })
    await restrict({
      restriction: {
        mode: 'clauz3-restricted',
        botId: input.botId,
        policyPath: '/policy.json'
      },
      sessionId: 'chat-1',
      workspaceId: 'bot-home',
      cwd: '/bots/dev',
      env: {},
      options: CLAUDE_STRUCTURED_BASE_OPTIONS
    })
    return {
      beforeRun: () => aroundRun!(async () => 'ran'),
      aroundRun: aroundRun!,
      clients,
      awaitingRun: awaitingRun!
    }
  }

  it("attests a bot turn's asker with the approver key before each run", async () => {
    const setAsker = vi.fn(async () => {})
    const dana: Clauz3Asker = {
      kind: 'member',
      name: 'Dana',
      via: 'Slack channel'
    }
    const botTurnAsker = vi.fn(async () => dana)
    const { beforeRun, clients } = await beforeRunOf({
      botId: 'bot_1',
      botTurnAsker,
      setAsker
    })
    // The service client holds the session's decision key, never the agent's submission token.
    expect(clients).toEqual([['http://127.0.0.1:1', 'decision']])
    expect(setAsker).not.toHaveBeenCalled()
    await beforeRun()
    expect(botTurnAsker).toHaveBeenCalledWith('chat-1')
    // Attested for the run, then cleared when it returns: a late submission is unattested.
    expect(setAsker.mock.calls).toEqual([[dana], [null]])
  })

  it('clears the asker only when the last run in flight returns, and when a run fails', async () => {
    const setAsker = vi.fn(async (_asker: Clauz3Asker | null) => {})
    const { aroundRun } = await beforeRunOf({
      botId: 'bot_1',
      botTurnAsker: async () => ({ kind: 'owner' }),
      setAsker
    })
    let finishFirst: () => void = () => {}
    const first = aroundRun(() => new Promise<void>((resolve) => (finishFirst = resolve)))
    await vi.waitFor(() => expect(setAsker).toHaveBeenCalledTimes(1))
    await aroundRun(async () => {})
    expect(setAsker.mock.calls).toEqual([[{ kind: 'owner' }], [{ kind: 'owner' }]])
    finishFirst()
    await first
    expect(setAsker.mock.calls.at(-1)).toEqual([null])
    await expect(
      aroundRun(async () => {
        throw new Error('bridge exited')
      })
    ).rejects.toThrow('bridge exited')
    expect(setAsker.mock.calls.at(-1)).toEqual([null])
  })

  it("attests the owner in the owner's own restricted chat", async () => {
    const setAsker = vi.fn(async () => {})
    const { beforeRun } = await beforeRunOf({ botId: null, setAsker })
    await beforeRun()
    expect(setAsker).toHaveBeenNthCalledWith(1, { kind: 'owner' })
  })

  it('fails the run when the asker cannot be read or the service refuses it', async () => {
    const unread = await beforeRunOf({ botId: 'bot_1' })
    await expect(unread.beforeRun()).rejects.toThrow(/whom this bot turn acts for/)
    const refused = await beforeRunOf({
      botId: 'bot_1',
      botTurnAsker: async () => ({ kind: 'owner' }),
      setAsker: async () => {
        throw new Error('the clauz3 approval service refused the attested asker (HTTP 404)')
      }
    })
    await expect(refused.beforeRun()).rejects.toThrow(/HTTP 404/)
  })

  it('tells the approval broker whether a run of the chat is waiting on its request', async () => {
    const { aroundRun, awaitingRun } = await beforeRunOf({
      botId: 'bot_1',
      botTurnAsker: async () => ({ kind: 'owner' })
    })
    expect(awaitingRun()).toBe(false)
    let finish: () => void = () => {}
    const run = aroundRun(() => new Promise<void>((resolve) => (finish = resolve)))
    await vi.waitFor(() => expect(awaitingRun()).toBe(true))
    finish()
    await run
    // The run gave up or finished: a card left pending would run nothing.
    expect(awaitingRun()).toBe(false)
  })
})
