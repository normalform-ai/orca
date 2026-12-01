import { describe, expect, it } from 'vitest'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import { clauz3SessionBefore, type Clauz3SessionBeforeDeps } from './clauz3-session-before'
import type { Clauz3BotSessionMode } from './clauz3-bot-settings'

const BOT = { id: 'bot_1', name: 'Clauz3 Dev' }
const POLICY = '/data/clauz3/bots/bot_1/policy.json'

function before(
  options: {
    agentMode?: 'native' | 'clauz3-restricted'
    botMode?: Clauz3BotSessionMode
    policyPath?: string | null
  } = {}
) {
  const deps: Clauz3SessionBeforeDeps = {
    settings: () => (options.agentMode ? { agentSessionModes: { claude: options.agentMode } } : {}),
    botOfHome: (workspaceId) => (workspaceId === 'bot-home' ? BOT : null),
    botSessionMode: async () => options.botMode ?? 'native',
    botPolicyPath: () => (options.policyPath === undefined ? POLICY : options.policyPath)
  }
  return clauz3SessionBefore(deps)
}

const botChat = agentSessionRecordFixture({
  sessionId: 's1',
  location: { workspaceId: 'bot-home' }
})
const worktreeChat = agentSessionRecordFixture({ sessionId: 's2', location: { workspaceId: 'wt' } })
const chat = (record = botChat, agent = 'claude') => ({ agent, record, readOnly: null })

describe('agent.session.before (clauz3)', () => {
  it('leaves every session native by default', async () => {
    expect(await before()(chat())).toEqual({ kind: 'native' })
    expect(await before()(chat(worktreeChat))).toEqual({ kind: 'native' })
  })

  it('restricts a restricted bot’s Claude chat with its own policy', async () => {
    expect(await before({ botMode: 'clauz3-restricted' })(chat())).toEqual({
      kind: 'restricted',
      restriction: { mode: 'clauz3-restricted', botId: 'bot_1', policyPath: POLICY }
    })
  })

  it('restricts a plain chat or structured worker with the worktree’s worker policy', async () => {
    expect(await before({ agentMode: 'clauz3-restricted' })(chat(worktreeChat))).toEqual({
      kind: 'restricted',
      restriction: { mode: 'clauz3-restricted', botId: null, policyPath: null }
    })
  })

  it('gives a bot chat its own policy even when only the agent-wide mode restricts it', async () => {
    const decision = await before({ agentMode: 'clauz3-restricted' })(chat())
    expect(decision.kind === 'restricted' && decision.restriction.policyPath).toBe(POLICY)
  })

  it.each(['codex', 'pi', 'opencode'])('refuses a restricted bot on %s', async (agent) => {
    const decision = await before({ botMode: 'clauz3-restricted' })(chat(botChat, agent))
    expect(decision.kind === 'refuse' && decision.reason).toMatch(/only for Claude chats/)
  })

  it('refuses Look around and keeps a tool-free tidy-up native', async () => {
    const restricted = before({ botMode: 'clauz3-restricted' })
    const look = await restricted({ ...chat(), readOnly: 'look-around' })
    const tidy = await restricted({ ...chat(), readOnly: 'reply-only' })
    expect([look.kind, tidy.kind]).toEqual(['refuse', 'native'])
  })

  it('refuses a bot whose id cannot name a policy file', async () => {
    const decision = await before({ botMode: 'clauz3-restricted', policyPath: null })(chat())
    expect(decision.kind).toBe('refuse')
  })

  it('fails closed when the fork store cannot be read', async () => {
    const decide = clauz3SessionBefore({
      settings: () => ({}),
      botOfHome: () => BOT,
      botSessionMode: async () => {
        throw new Error('malformed clauz3/settings.json')
      },
      botPolicyPath: () => null
    })
    await expect(decide(chat())).rejects.toThrow(/malformed/)
  })
})
