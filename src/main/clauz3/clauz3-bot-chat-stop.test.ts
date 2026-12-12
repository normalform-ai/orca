import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { stopBotChats, type BotChatStopHost } from './clauz3-bot-chat-stop'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stopBotChats reads only id, name and folderWorkspaceId.
const BOT = { id: 'bot_1', name: 'Asker Check', folderWorkspaceId: 'home-1' } as Bot

function host(
  chats: Record<string, string>,
  failing: string[] = []
): BotChatStopHost & {
  closed: string[]
} {
  const loaded = new Set(Object.keys(chats))
  const closed: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stopBotChats calls only loadedSessionIds, close and getConversation, all built here.
  return {
    closed,
    loadedSessionIds: () => [...loaded],
    close: vi.fn(async (id: string) => {
      if (failing.includes(id)) {
        throw new Error('child would not stop')
      }
      closed.push(id)
      loaded.delete(id)
    }),
    deps: {
      store: {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only location.workspaceId is read.
        getConversation: (id: string) => ({ location: { workspaceId: chats[id] } }) as never
      }
    }
  } as never
}

describe('stopBotChats', () => {
  const home = folderWorkspaceKey('home-1')

  it("stops only the bot's own running chats, so each restarts under the new mode", async () => {
    const running = host({ homeChat: home, sideChat: home, otherBot: 'folder:other' })
    await expect(stopBotChats(running, BOT)).resolves.toBe(2)
    expect(running.closed.sort()).toEqual(['homeChat', 'sideChat'])
  })

  it('reports a chat it could not stop rather than leave it silently on the old mode', async () => {
    const running = host({ homeChat: home }, ['homeChat'])
    await expect(stopBotChats(running, BOT)).rejects.toThrow(/not every running chat/)
  })

  it('does nothing without a chat host', async () => {
    await expect(stopBotChats(null, BOT)).resolves.toBe(0)
  })
})
