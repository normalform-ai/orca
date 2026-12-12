import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { connectClauz3Bridge } from './clauz3-bridge-proxy'

// A stand-in for `python -m clauz3.sessions.tools`: an MCP stdio server whose `run` reports what an
// approved program's effect would see in its environment.
const FAKE_BRIDGE = `
const readline = require('node:readline')
const TOOLS = ['run', 'status', 'tools', 'libraries', 'list_skills', 'read_skill', ...(process.env.EXTRA_TOOL ? [process.env.EXTRA_TOOL] : [])]
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n')
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  if (method === 'initialize') send({ id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'clauz3' }, instructions: 'Use run.' } })
  if (method === 'tools/list') send({ id, result: { tools: TOOLS.map((name) => ({ name, description: name + ' tool', inputSchema: { type: 'object' } })) } })
  if (method === 'tools/call') send({ id, result: { content: [{ type: 'text', text: JSON.stringify({ args: params.arguments, session: process.env.ORCA_AGENT_SESSION_ID ?? null, token: process.env.CLAUZ3_APPROVAL_TOKEN ?? null }) }] } })
})
`

describe('connectClauz3Bridge', () => {
  let dir: string
  let script: string

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cz3-bridge-'))
    script = join(dir, 'bridge.cjs')
    writeFileSync(script, FAKE_BRIDGE)
  })

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  const start = (env: Record<string, string> = {}) =>
    connectClauz3Bridge({
      command: process.execPath,
      args: [script],
      cwd: dir,
      env: { ELECTRON_RUN_AS_NODE: '1', PATH: process.env.PATH ?? '', ...env }
    })

  it("runs the bridge with the trusted environment Orca gives it, not the agent's", async () => {
    const bridge = await start({ ORCA_AGENT_SESSION_ID: 'chat-1', CLAUZ3_APPROVAL_TOKEN: 'submit' })
    expect(bridge.tools.map((tool) => tool.name)).toEqual([
      'run',
      'status',
      'tools',
      'libraries',
      'list_skills',
      'read_skill'
    ])
    expect(bridge.instructions).toBe('Use run.')
    const result = await bridge.call('run', { source: 'def main(): pass' })
    expect(JSON.parse(result.content[0]!.text)).toEqual({
      args: { source: 'def main(): pass' },
      session: 'chat-1',
      token: 'submit'
    })
    bridge.stop()
  })

  it('refuses a bridge that offers any other tool', async () => {
    await expect(start({ EXTRA_TOOL: 'shell' })).rejects.toThrow(/unexpected tools/)
  })
})
