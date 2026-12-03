// The fork's `agent.session.before` provider: which structured sessions run as restricted clauz3
// sessions, and which are refused because Orca cannot restrict them yet.
import {
  CLAUZ3_STRUCTURED_RESTRICTED_AGENTS,
  type AgentSessionModeSettings
} from '../../shared/agent-launch/restricted/clauz3-restricted-launch'
import type {
  StructuredSessionBefore,
  StructuredSessionDecision
} from '../runtime/agent-session/launch/structured-session-before'
import type { Clauz3BotSessionMode } from './clauz3-bot-settings'

export type Clauz3SessionBeforeDeps = {
  /** This host's per-agent session modes (orca#2's `agentSessionModes`). */
  settings: () => AgentSessionModeSettings | null | undefined
  /** The bot whose home folder is this workspace, if any. */
  botOfHome: (workspaceId: string) => { id: string; name: string } | null
  /** The bot's session mode from the fork store; rejects when the store can't be read. */
  botSessionMode: (botId: string) => Promise<Clauz3BotSessionMode>
  /** The bot's main-written policy file; null when the bot id can't name one. */
  botPolicyPath: (botId: string) => string | null
}

function refuse(reason: string): StructuredSessionDecision {
  return { kind: 'refuse', reason }
}

export function clauz3SessionBefore(deps: Clauz3SessionBeforeDeps): StructuredSessionBefore {
  return async ({ agent, record, readOnly }) => {
    const bot = deps.botOfHome(record.location.workspaceId)
    const botRestricted =
      bot !== null && (await deps.botSessionMode(bot.id)) === 'clauz3-restricted'
    const agentModes: Partial<Record<string, string>> | undefined =
      deps.settings()?.agentSessionModes
    const agentRestricted = agentModes?.[agent] === 'clauz3-restricted'
    if (!botRestricted && !agentRestricted) {
      return { kind: 'native' }
    }
    const who = bot ? `The bot ${bot.name}` : `This ${agent} chat`
    if (!CLAUZ3_STRUCTURED_RESTRICTED_AGENTS.includes(agent)) {
      return refuse(
        `${who} runs as a restricted clauz3 session, which Orca can start only for Claude chats; ` +
          `${agent} is refused. Pick Claude for it, or turn the restriction off.`
      )
    }
    // A tidy-up has no tools at all, which no restriction can narrow.
    if (readOnly === 'reply-only') {
      return { kind: 'native' }
    }
    // Look around reads through a shell allow-list, which a restricted session never has.
    if (readOnly === 'look-around') {
      return refuse(
        `${who} runs as a restricted clauz3 session, so Look around (which reads through a shell) ` +
          'is refused until it runs through clauz3.'
      )
    }
    // A bot's chat always uses its own policy, even when only the agent-wide mode restricts it;
    // a bot the owner never turned on has none written, and clauz3 then refuses to start.
    if (bot) {
      const policyPath = deps.botPolicyPath(bot.id)
      if (!policyPath) {
        return refuse(`${who} has no clauz3 policy, so its restricted chat cannot start.`)
      }
      return {
        kind: 'restricted',
        restriction: { mode: 'clauz3-restricted', botId: bot.id, policyPath }
      }
    }
    // A plain chat or structured worker uses the worker policy its worktree's agents/orca ships.
    return {
      kind: 'restricted',
      restriction: { mode: 'clauz3-restricted', botId: null, policyPath: null }
    }
  }
}
