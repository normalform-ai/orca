import type { Clauz3RuleEnforcement } from './clauz3-bot-policy'

/** A bot's clauz3 settings as the owner's settings page shows them. */
export type Clauz3BotSessionView = {
  botId: string
  sessionMode: 'native' | 'clauz3-restricted'
  /** Only Claude bots can run restricted. */
  agentSupported: boolean
  /** Where main writes the bot's approval policy. */
  policyPath: string | null
  /** The libraries the bot's folder must have installed (`clauz3 install …`). */
  libraries: string[]
  rules: Clauz3RuleEnforcement[]
}
