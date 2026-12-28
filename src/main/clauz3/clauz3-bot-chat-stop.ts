// A bot's session mode applies when its chat's agent starts. A bot's chats stay loaded for days
// (its Home Chat above all), so changing the mode stops their running agents: each starts again,
// under the new mode, at its next message. Without this, turning restriction on would leave every
// chat already running unrestricted.
import type { Bot } from '../../shared/bot-types'
import { botOfHomeWorkspace } from '../../shared/bots/workspaces/bot-homes'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'

export type BotChatStopHost = Pick<StructuredAgentSessionHost, 'loadedSessionIds' | 'close'> & {
  deps: { store: Pick<StructuredAgentSessionHost['deps']['store'], 'getConversation'> }
}

/** Stop every running chat agent in `bot`'s home; rejects unless all are proven gone. */
export async function stopBotChats(host: BotChatStopHost | null, bot: Bot): Promise<number> {
  if (!host) {
    return 0
  }
  const ofBot = (id: string): boolean =>
    botOfHomeWorkspace([bot], host.deps.store.getConversation(id)?.location.workspaceId) !== null
  const ids = host.loadedSessionIds().filter(ofBot)
  // Every close settles before the setting reports back, even when one rejects.
  const closes = await Promise.allSettled(ids.map((id) => host.close(id, 'evict')))
  const stillLoaded = host.loadedSessionIds().some((id) => ids.includes(id))
  if (stillLoaded || closes.some((close) => close.status === 'rejected')) {
    throw new Error(
      `${bot.name}'s session mode is saved, but not every running chat could be stopped, so some ` +
        'still run under the old mode until they restart. Try again.'
    )
  }
  return ids.length
}
