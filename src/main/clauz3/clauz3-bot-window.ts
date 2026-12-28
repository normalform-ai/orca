// Window-only: a bot's clauz3 session mode changes only on the owner's word in this app's main
// frame. No runtime RPC, CLI verb, bot tool, plugin frame or paired client reaches these
// handlers, so a bot cannot loosen its own restriction.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ipcMain, type BrowserWindow } from 'electron'
import { z } from 'zod'
import type { Bot } from '../../shared/bot-types'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import {
  clauz3BotRuleEnforcements,
  CLAUZ3_BOT_LIBRARIES
} from '../../shared/clauz3/clauz3-bot-policy'
import type { Clauz3BotSessionView } from '../../shared/clauz3/clauz3-bot-session-view'
import { botHomeFolder } from '../bots/workspaces/bot-home'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { isOwnerFrame } from './clauz3-approval-window'
import { Clauz3BotSettingsStore } from './clauz3-bot-settings'
import { stopBotChats } from './clauz3-bot-chat-stop'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'

const GET = 'clauz3Bots:get'
const SET = 'clauz3Bots:set'

const BotArgs = lazyZodSchema(() => z.object({ botId: z.string().min(1).max(128) }))
const SetArgs = lazyZodSchema(() =>
  z.object({
    botId: z.string().min(1).max(128),
    sessionMode: z.enum(['native', 'clauz3-restricted'])
  })
)

async function view(store: Clauz3BotSettingsStore, bot: Bot): Promise<Clauz3BotSessionView> {
  // A bot without a MEMORY.md has no rules yet.
  const memory = await readFile(join(botHomeFolder(bot), 'MEMORY.md'), 'utf8').catch(() => '')
  return {
    botId: bot.id,
    sessionMode: await store.sessionMode(bot.id),
    agentSupported: bot.agent === 'claude',
    policyPath: store.policyPath(bot.id),
    libraries: [...CLAUZ3_BOT_LIBRARIES],
    rules: clauz3BotRuleEnforcements(memory)
  }
}

export function registerClauz3BotWindow(
  mainWindow: BrowserWindow,
  bots: () => readonly Bot[]
): void {
  const store = new Clauz3BotSettingsStore(getProfileUserDataPath())
  const botById = (botId: string): Bot => {
    const bot = bots().find((entry) => entry.id === botId)
    if (!bot) {
      throw new Error(`no bot ${botId} on this computer`)
    }
    return bot
  }
  ipcMain.removeHandler(GET)
  ipcMain.removeHandler(SET)
  ipcMain.handle(GET, (event, raw: unknown) => {
    if (!isOwnerFrame(event, mainWindow)) {
      throw new Error('clauz3 bot settings are only available to the Orca window')
    }
    return view(store, botById(BotArgs.parse(raw).botId))
  })
  ipcMain.handle(SET, async (event, raw: unknown) => {
    if (!isOwnerFrame(event, mainWindow)) {
      throw new Error('clauz3 bot settings can only be changed in the Orca window')
    }
    const args = SetArgs.parse(raw)
    const bot = botById(args.botId)
    if (args.sessionMode === 'clauz3-restricted' && bot.agent !== 'claude') {
      throw new Error('only Claude bots can run as restricted clauz3 sessions')
    }
    const changed = (await store.sessionMode(bot.id)) !== args.sessionMode
    await store.setSessionMode(bot.id, args.sessionMode)
    // The mode applies when a chat's agent starts: stop the bot's running chats so each restarts
    // under it at its next message, rather than keep its old launch indefinitely.
    if (changed) {
      await stopBotChats(getStructuredAgentSessionHost(), bot)
    }
    return view(store, bot)
  })
}
