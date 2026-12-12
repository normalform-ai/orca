import type { Clauz3BotSessionView } from '../../shared/clauz3/clauz3-bot-session-view'

/** Window-only; see main/clauz3/clauz3-bot-window.ts. */
export type Clauz3BotsApi = {
  get: (args: { botId: string }) => Promise<Clauz3BotSessionView>
  set: (args: {
    botId: string
    sessionMode: Clauz3BotSessionView['sessionMode']
  }) => Promise<Clauz3BotSessionView>
}
