import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ClaudeStreamJsonLaunch } from '../claude-stream-json-connection'

const relayed = vi.hoisted(() => vi.fn(async (): Promise<unknown> => null))
vi.mock('../../provider-relay/app-provider-relays', async (original) => ({
  ...(await original<object>()),
  launchRelayedProviderProcess: relayed
}))
import { claudeChatConnectionOpener } from './claude-kept-agent-connection'

const LAUNCH: ClaudeStreamJsonLaunch = {
  pathToClaudeCodeExecutable: 'claude',
  cwd: '/tmp',
  options: {}
}

/** An agent that kept running, unrestricted, while Orca was closed; its close ends in `root`. */
function keptAgent(root: 'exited' | 'live') {
  const stdout = Object.assign(new PassThrough(), {
    relayRecords: { claim: () => {}, taken: () => {} }
  })
  const closeWriter = vi.fn(async () => ({ root, tree: root }))
  relayed.mockResolvedValueOnce({
    child: {
      stdout,
      stdin: new PassThrough(),
      initializeLine: null,
      kept: { lines: new Map(), drop: () => {} }
    },
    managed: { closeWriter, onExit: () => {}, rootVerdict: root }
  })
  return closeWriter
}

afterEach(() => relayed.mockReset())

describe('claudeChatConnectionOpener', () => {
  it.each([
    ['ends a kept unrestricted agent first', 'exited' as const, 'spawned', 1],
    ['refuses while a kept unrestricted agent still runs', 'live' as const, /still running/, 0]
  ])('a restricted launch %s', async (_name, root, error, spawns) => {
    const closeWriter = keptAgent(root)
    const spawn = vi.fn(async () => {
      throw new Error('spawned')
    })
    const open = claudeChatConnectionOpener('kept-chat', spawn, {
      appBoundGrants: true,
      restricted: { sandboxProfile: null }
    })
    await expect(open(LAUNCH, {})).rejects.toThrow(error)
    expect(closeWriter).toHaveBeenCalledOnce()
    expect(spawn).toHaveBeenCalledTimes(spawns)
  })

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
