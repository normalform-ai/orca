import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  clauz3EmbeddedArgs,
  parseEmbeddedLine,
  startClauz3EmbeddedSession,
  type Clauz3EmbeddedSession
} from './clauz3-embedded-session'

const TOOLS = ['run', 'tools', 'libraries', 'status', 'list_skills', 'read_skill'].map(
  (name) => `mcp__clauz3__${name}`
)

function handed(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    origin: 'http://127.0.0.1:41234',
    key: 'approver-key',
    login_url: 'http://127.0.0.1:41234/ui/login?key=approver-key',
    session_id: 'c3-session',
    mcp_server_name: 'clauz3',
    mcp_server: {
      command: '/venv/bin/python',
      args: ['-P', '-m', 'clauz3.sessions.tools', '/bots/dev'],
      env: {
        CLAUZ3_APPROVAL_SERVICE: 'http://127.0.0.1:41234',
        CLAUZ3_APPROVAL_TOKEN: 'submit'
      }
    },
    allowed_tools: TOOLS,
    tools: [],
    setting_sources: [],
    settings: { disableAllHooks: true },
    permission_mode: 'dontAsk',
    cli_flags: ['--strict-mcp-config', '--no-chrome', '--restricted'],
    agent_env: { ENABLE_CLAUDEAI_MCP_SERVERS: 'false' },
    env_unset: { prefixes: ['CLAUZ3_APPROVAL'], names: ['CLAUZ3_RUN_STATUS_FILE'] },
    min_claude_version: '2.1.283',
    instructions: 'You are running inside a clauz3 session.',
    ...overrides
  }
}

describe('parseEmbeddedLine', () => {
  it('reads the key and the restricted session spec', () => {
    const parsed = parseEmbeddedLine(JSON.stringify(handed()))
    expect(parsed?.key).toBe('approver-key')
    expect(parsed?.spec.mcpServer.args).toContain('clauz3.sessions.tools')
    expect(parsed?.spec.allowedTools).toEqual(TOOLS)
    expect(parsed?.spec.cliFlags).toContain('--restricted')
    expect(parsed?.spec.agentEnv).toEqual({ ENABLE_CLAUDEAI_MCP_SERVERS: 'false' })
  })

  it.each([
    ['a remote origin', { origin: 'http://10.0.0.5:41234' }],
    ['built-in tools', { tools: ['Bash'] }],
    ['setting sources', { setting_sources: ['user'] }],
    ['an extra allowed tool', { allowed_tools: [...TOOLS, 'Bash'] }],
    ['a missing bridge tool', { allowed_tools: TOOLS.slice(1) }],
    ['hooks left on', { settings: { disableAllHooks: false } }],
    ['another permission mode', { permission_mode: 'default' }],
    ['no --restricted flag', { cli_flags: ['--no-chrome'] }],
    ['a flag with a value', { cli_flags: ['--restricted', '--settings={}'] }],
    ['no agent env', { agent_env: undefined }],
    ['no env scrub list', { env_unset: undefined }],
    [
      'a decision token in the bridge env',
      {
        mcp_server: {
          command: 'py',
          args: [],
          env: { CLAUZ3_APPROVAL_DECISION_TOKEN: 'x' }
        }
      }
    ],
    [
      'the approver key in the bridge env',
      {
        mcp_server: { command: 'py', args: [], env: { OTHER: 'approver-key' } }
      }
    ],
    ['a non-string bridge env', { mcp_server: { command: 'py', args: [], env: { A: 1 } } }]
  ])('refuses %s', (_case, overrides) => {
    expect(parseEmbeddedLine(JSON.stringify(handed(overrides)))).toBeNull()
  })

  it('refuses a line that is not JSON', () => {
    expect(parseEmbeddedLine('Approval service: http://127.0.0.1:1')).toBeNull()
  })
})

describe('startClauz3EmbeddedSession', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-clauz3-embedded-'))
  let session: Clauz3EmbeddedSession | null = null
  afterEach(async () => {
    session?.stop()
    await session?.exited
    session = null
  })

  /** A stand-in clauz3: checks its argv, hands `line` over fd 3, then serves until stdin closes. */
  function fakeClauz3(line: string, name: string): string {
    const script = join(dir, name)
    writeFileSync(
      script,
      `#!/usr/bin/env node
const fs = require('node:fs')
const expected = ${JSON.stringify(clauz3EmbeddedArgs('/policy.json'))}
if (JSON.stringify(process.argv.slice(2)) !== JSON.stringify(expected)) {
  process.stderr.write('error: unexpected argv ' + process.argv.slice(2).join(' ') + '\\n')
  process.exit(2)
}
fs.writeSync(3, ${JSON.stringify(line)} + '\\n')
fs.closeSync(3)
process.stdin.on('end', () => process.exit(0))
process.stdin.resume()
`
    )
    chmodSync(script, 0o755)
    return script
  }

  it('reads the hand-off from fd 3 and stops when stdin closes', async () => {
    const command = fakeClauz3(JSON.stringify(handed()), 'clauz3-ok')
    session = await startClauz3EmbeddedSession({
      command,
      cwd: dir,
      env: { PATH: process.env.PATH ?? '' },
      policyPath: '/policy.json'
    })
    expect(session.origin).toBe('http://127.0.0.1:41234')
    expect(session.spec.sessionId).toBe('c3-session')
    session.stop()
    await session.exited
  })

  it('rejects a malformed hand-off and stops clauz3', async () => {
    const command = fakeClauz3(JSON.stringify(handed({ tools: ['Bash'] })), 'clauz3-bad')
    await expect(
      startClauz3EmbeddedSession({
        command,
        cwd: dir,
        env: { PATH: process.env.PATH ?? '' },
        policyPath: '/policy.json'
      })
    ).rejects.toThrow(/malformed embedded session/)
  })

  it('reports clauz3’s own error when it exits without a hand-off', async () => {
    const script = join(dir, 'clauz3-fails')
    writeFileSync(
      script,
      "#!/usr/bin/env node\nprocess.stderr.write('error: no installed tools\\n'); process.exit(2)\n"
    )
    chmodSync(script, 0o755)
    await expect(
      startClauz3EmbeddedSession({
        command: script,
        cwd: dir,
        env: { PATH: process.env.PATH ?? '' },
        policyPath: '/policy.json'
      })
    ).rejects.toThrow(/exited before handing over the session: error: no installed tools/)
  })
})
