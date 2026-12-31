// What the fork adds to a host's structured-session runtime: `agent.session.before` and the Claude
// restrictor, both reading this host's settings, its bots and the fork's per-bot store.
import type { Bot } from '../../shared/bot-types'
import type { AgentSessionModeSettings } from '../../shared/agent-launch/restricted/clauz3-restricted-launch'
import { createBotLookupIndex } from '../../shared/bots/core/bot-lookup-index'
import type { StructuredAgentSessionRuntimeDeps } from '../runtime/agent-session/installation/structured-agent-session-runtime-contract'
import { Clauz3BotSettingsStore } from './clauz3-bot-settings'
import { clauz3ClaudeSessionRestrictor } from './clauz3-claude-session'
import { clauz3SessionBefore } from './clauz3-session-before'
import type { BotActingTurn } from '../bots/access/bot-request-asker'
import { clauz3AskerOfTurn } from './clauz3-turn-asker'

export function clauz3StructuredSessionDeps(input: {
  userData: string
  settings: () => AgentSessionModeSettings | null | undefined
  bots: () => readonly Bot[]
  /** Whom a bot chat's running turn acts for, as Orca recorded it (readBotTurn). */
  readBotActingTurn: (sessionId: string) => Promise<BotActingTurn>
}): Required<
  Pick<StructuredAgentSessionRuntimeDeps, 'structuredSessionBefore' | 'restrictClaudeSession'>
> {
  const store = new Clauz3BotSettingsStore(input.userData)
  const lookup = createBotLookupIndex(input.bots)
  return {
    structuredSessionBefore: clauz3SessionBefore({
      settings: input.settings,
      botOfHome: (workspaceId) => {
        const bot = lookup.byHome(workspaceId)
        return bot ? { id: bot.id, name: bot.name } : null
      },
      botSessionMode: (botId) => store.sessionMode(botId),
      botPolicyPath: (botId) => store.policyPath(botId)
    }),
    restrictClaudeSession: clauz3ClaudeSessionRestrictor({
      clauz3Command: () => input.settings()?.clauz3Command,
      botTurnAsker: async (sessionId) => clauz3AskerOfTurn(await input.readBotActingTurn(sessionId))
    })
  }
}
