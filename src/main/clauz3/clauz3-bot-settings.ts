// The fork's own store for per-bot clauz3 settings, under Orca's user data, so no upstream schema
// (BotSchema, GlobalSettings) changes: `clauz3/settings.json`, and each restricted bot's
// main-written policy at `clauz3/bots/<botId>/policy.json`. Only main writes either, and only on
// the owner's word from the Orca window; a restricted bot has no tool that reaches them.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { clauz3BotPolicy } from '../../shared/clauz3/clauz3-bot-policy'

export type Clauz3BotSessionMode = 'native' | 'clauz3-restricted'

const SettingsFile = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    bots: z.record(
      z.string(),
      z.looseObject({ sessionMode: z.enum(['native', 'clauz3-restricted']) })
    )
  })
)
type SettingsFile = z.infer<typeof SettingsFile>

const SAFE_BOT_ID = /^[A-Za-z0-9_-]{1,128}$/

/** Owner-only file, replaced whole so a reader never sees half of it. */
async function writePrivateFile(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
  await writeFile(temporary, text, { mode: 0o600 })
  await rename(temporary, path)
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

export class Clauz3BotSettingsStore {
  readonly #root: string

  /** `userData`: the profile's user data folder; the store lives in its `clauz3/` folder. */
  constructor(userData: string) {
    this.#root = join(userData, 'clauz3')
  }

  get settingsPath(): string {
    return join(this.#root, 'settings.json')
  }

  /** Where the bot's policy is written; null for an id that is not a plain folder name. */
  policyPath(botId: string): string | null {
    return SAFE_BOT_ID.test(botId) ? join(this.#root, 'bots', botId, 'policy.json') : null
  }

  /**
   * The bot's session mode. Native when the store is absent; an unreadable or malformed store
   * rejects, so a launch fails closed instead of guessing.
   */
  async sessionMode(botId: string): Promise<Clauz3BotSessionMode> {
    return (await this.#read()).bots[botId]?.sessionMode ?? 'native'
  }

  /** Turn restriction on or off for a bot. On writes the bot's policy first, then the mode. */
  async setSessionMode(botId: string, mode: Clauz3BotSessionMode): Promise<void> {
    const policyPath = this.policyPath(botId)
    if (!policyPath) {
      throw new Error(`not a bot id: ${botId}`)
    }
    if (mode === 'clauz3-restricted') {
      await writePrivateFile(policyPath, `${JSON.stringify(clauz3BotPolicy(), null, 2)}\n`)
    }
    const file = await this.#read()
    const bots = { ...file.bots, [botId]: { ...file.bots[botId], sessionMode: mode } }
    await writePrivateFile(
      this.settingsPath,
      `${JSON.stringify({ version: 1, bots } satisfies SettingsFile, null, 2)}\n`
    )
  }

  async #read(): Promise<SettingsFile> {
    const text = await readFile(this.settingsPath, 'utf8').catch((error: unknown) => {
      if (isMissing(error)) {
        return null
      }
      throw error
    })
    return text === null ? { version: 1, bots: {} } : SettingsFile.parse(JSON.parse(text))
  }
}
