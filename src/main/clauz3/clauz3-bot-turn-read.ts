// The runtime's read of whom a bot chat's running turn acts for, for the asker a restricted bot
// attests to clauz3 (clauz3-turn-asker). Loaded on first use: the read pulls in the bot RPC layer.
import type { BotActingTurn } from '../bots/access/bot-request-asker'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

export async function readRuntimeBotActingTurn(
  runtime: OrcaRuntimeService,
  sessionId: string
): Promise<BotActingTurn> {
  const { readBotTurn } =
    await import('../runtime/rpc/methods/orchestration/messaging/bot-turn-read')
  return (await readBotTurn(runtime, runtime.getOrchestrationDb(), sessionId)).turn
}
