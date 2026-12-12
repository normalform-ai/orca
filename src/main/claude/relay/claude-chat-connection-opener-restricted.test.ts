import { describe, expect, it } from 'vitest'
import type { ClaudeStreamJsonLaunch } from '../claude-stream-json-connection'
import { claudeChatConnectionOpener } from './claude-kept-agent-connection'

const LAUNCH: ClaudeStreamJsonLaunch = {
  pathToClaudeCodeExecutable: 'claude',
  cwd: '/tmp',
  options: {}
}

describe('claudeChatConnectionOpener', () => {
  it.each([
    ['a restricted clauz3 launch spawns its agent restricted', { sandboxProfile: '(version 1)' }],
    ['a restricted launch with no sandbox still spawns restricted', { sandboxProfile: null }]
  ])('%s', async (_name, restricted) => {
    const spawned: ClaudeStreamJsonLaunch[] = []
    const open = claudeChatConnectionOpener(
      'restricted-chat',
      async (launch) => {
        spawned.push(launch)
        throw new Error('spawned')
      },
      { appBoundGrants: true, restricted }
    )
    await expect(open(LAUNCH, {})).rejects.toThrow('spawned')
    expect(spawned).toEqual([{ ...LAUNCH, restricted }])
  })

  it('an unrestricted launch spawns as given', async () => {
    const spawned: ClaudeStreamJsonLaunch[] = []
    const open = claudeChatConnectionOpener(
      'plain-chat',
      async (launch) => {
        spawned.push(launch)
        throw new Error('spawned')
      },
      { appBoundGrants: true }
    )
    await expect(open(LAUNCH, {})).rejects.toThrow('spawned')
    expect(spawned).toEqual([LAUNCH])
  })
})
