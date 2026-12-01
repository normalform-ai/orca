import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Clauz3BotSettingsStore } from './clauz3-bot-settings'

const fresh = async () =>
  new Clauz3BotSettingsStore(await mkdtemp(join(tmpdir(), 'orca-clauz3-store-')))

describe('Clauz3BotSettingsStore', () => {
  it('is native for every bot until the owner turns restriction on', async () => {
    expect(await (await fresh()).sessionMode('bot_1')).toBe('native')
  })

  it('writes the bot’s policy (owner-only) before its mode', async () => {
    const store = await fresh()
    await store.setSessionMode('bot_1', 'clauz3-restricted')
    expect(await store.sessionMode('bot_1')).toBe('clauz3-restricted')
    expect(await store.sessionMode('bot_2')).toBe('native')
    const policyPath = store.policyPath('bot_1') ?? ''
    const policy: { rules: { name: string }[] } = JSON.parse(await readFile(policyPath, 'utf8'))
    expect(policy.rules.map((rule) => rule.name)).toEqual(['bot-reads'])
    expect((await stat(policyPath)).mode & 0o777).toBe(0o600)
    await store.setSessionMode('bot_1', 'native')
    expect(await store.sessionMode('bot_1')).toBe('native')
  })

  it('names no policy for an id that is not a plain folder name', async () => {
    const store = await fresh()
    expect(store.policyPath('../escape')).toBeNull()
    await expect(store.setSessionMode('../escape', 'clauz3-restricted')).rejects.toThrow(
      /not a bot id/
    )
  })

  it('rejects a malformed store, so a launch fails closed', async () => {
    const store = await fresh()
    await mkdir(dirname(store.settingsPath), { recursive: true })
    await writeFile(
      store.settingsPath,
      '{"version": 1, "bots": {"bot_1": {"sessionMode": "open"}}}'
    )
    await expect(store.sessionMode('bot_1')).rejects.toThrow()
  })
})
