import { describe, expect, it } from 'vitest'
import type {
  McpSdkServerConfigWithInstance,
  PreToolUseHookInput
} from '@anthropic-ai/claude-agent-sdk'
import { CLAUDE_STRUCTURED_BASE_OPTIONS } from '../claude/structured/launch/claude-structured-launch-resolution'
import type { ClaudeStructuredSdkOptions } from '../claude/structured/launch/claude-structured-launch-resolution'
import {
  clauz3OnlyBridgeTools,
  restrictClaudeOptions,
  CLAUZ3_RESTRICTED_CHAT_NOTE
} from './clauz3-claude-restriction'
import { withoutUnsetEnv } from './clauz3-claude-session'
import type { Clauz3EmbeddedSpec } from './clauz3-embedded-session'

const TOOLS = ['run', 'tools', 'libraries', 'status', 'list_skills', 'read_skill'].map(
  (name) => `mcp__clauz3__${name}`
)
const SPEC: Clauz3EmbeddedSpec = {
  sessionId: 'c3-session',
  mcpServerName: 'clauz3',
  mcpServer: {
    command: '/venv/bin/python',
    args: ['-P', '-m', 'clauz3.sessions.tools', '/bots/dev'],
    env: {
      CLAUZ3_APPROVAL_SERVICE: 'http://127.0.0.1:5000',
      CLAUZ3_APPROVAL_TOKEN: 'submission-token-0123'
    }
  },
  allowedTools: TOOLS,
  settings: { disableAllHooks: true, enabledPlugins: {} },
  cliFlags: ['--strict-mcp-config', '--no-chrome', '--restricted'],
  agentEnv: { ENABLE_CLAUDEAI_MCP_SERVERS: 'false' },
  envUnset: { prefixes: ['CLAUZ3_APPROVAL'], names: ['CLAUZ3_RUN_STATUS_FILE'] },
  minClaudeVersion: '2.1.283',
  instructions: 'You are running inside a clauz3 session.'
}

/** A bot chat's options as Orca builds them, with every extra a native launch gets. */
const NATIVE: ClaudeStructuredSdkOptions = {
  ...CLAUDE_STRUCTURED_BASE_OPTIONS,
  systemPrompt: {
    type: 'preset',
    preset: 'claude_code',
    append: 'You are the bot Dev.'
  },
  permissionMode: 'default',
  additionalDirectories: ['/attachments', '/bots/dev/linked'],
  plugins: [{ type: 'local', path: '/visuals' }],
  mcpServers: { 'orca-bot': { type: 'stdio', command: 'orca', args: ['mcp'] } },
  mcpServersDelivery: 'argv',
  disallowedTools: ['WebFetch'],
  extraArgs: {
    'replay-user-messages': null,
    'thinking-display': 'summarized',
    'dangerously-skip-permissions': null,
    chrome: null,
    'plugin-dir': '/user/plugin'
  },
  sessionId: 'claude-session'
}

/** The in-process server Orca hands Claude in place of the stdio bridge (clauz3-bridge-proxy). */
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: restrictClaudeOptions only places it.
const BRIDGE = {
  type: 'sdk',
  name: 'clauz3',
  instance: {}
} as unknown as McpSdkServerConfigWithInstance

describe('restrictClaudeOptions', () => {
  const restricted = restrictClaudeOptions(NATIVE, SPEC, BRIDGE)

  it('leaves only the clauz3 bridge: no built-in tools, sources, plugins or other servers', () => {
    expect(restricted.tools).toEqual([])
    expect(restricted.allowedTools).toEqual(TOOLS)
    expect(restricted.settingSources).toEqual([])
    expect(restricted.strictMcpConfig).toBe(true)
    expect(Object.keys(restricted.mcpServers ?? {})).toEqual(['clauz3'])
    // Orca runs the bridge itself: its command and environment never reach Claude's argv.
    expect(restricted.mcpServers?.clauz3).toBe(BRIDGE)
    expect(JSON.stringify(restricted)).not.toContain('submission-token-0123')
    expect(restricted.permissionMode).toBe('dontAsk')
    expect(restricted.settings).toEqual(SPEC.settings)
    expect(restricted.plugins).toBeUndefined()
    expect(restricted.additionalDirectories).toBeUndefined()
    expect(restricted.disallowedTools).toBeUndefined()
  })

  it('drops every launch flag but the transport’s own', () => {
    // clauz3's own flags are added; strictMcpConfig already covers --strict-mcp-config.
    expect(restricted.extraArgs).toEqual({
      'replay-user-messages': null,
      'thinking-display': 'summarized',
      'no-chrome': null,
      restricted: null
    })
  })

  it('keeps the chat’s identity and instructions, with clauz3’s after them', () => {
    expect(restricted.sessionId).toBe('claude-session')
    const prompt = restricted.systemPrompt
    const append = prompt && typeof prompt === 'object' && 'append' in prompt ? prompt.append : ''
    expect(append?.startsWith('You are the bot Dev.')).toBe(true)
    expect(append).toContain('inside a clauz3 session')
    expect(append).toContain('restricted clauz3 session')
  })
})

describe('clauz3OnlyBridgeTools', () => {
  const hook = clauz3OnlyBridgeTools(TOOLS)
  const call = (tool_name: string) => {
    const input: PreToolUseHookInput = {
      hook_event_name: 'PreToolUse',
      tool_name,
      tool_input: {},
      tool_use_id: 'u',
      session_id: 's',
      transcript_path: '/t',
      cwd: '/c'
    }
    return hook(input, 'u', { signal: new AbortController().signal })
  }

  it.each(['Bash', 'Read', 'WebFetch', 'mcp__orca__bot_reply', 'Task'])(
    'denies %s',
    async (tool) => {
      expect(await call(tool)).toMatchObject({
        hookSpecificOutput: { permissionDecision: 'deny' }
      })
    }
  )

  it('lets the bridge’s own tools through to the allow list', async () => {
    expect(await call('mcp__clauz3__run')).toEqual({})
  })
})

describe('withoutUnsetEnv', () => {
  it('drops what clauz3 scrubs from its own launches and keeps the rest', () => {
    expect(
      withoutUnsetEnv(
        {
          PATH: '/bin',
          CLAUZ3_APPROVAL_SIGNING_KEY: 'stale',
          CLAUZ3_RUN_STATUS_FILE: '/tmp/x',
          ORCA_AGENT_SESSION_ID: 's1'
        },
        SPEC.envUnset
      )
    ).toEqual({ PATH: '/bin', ORCA_AGENT_SESSION_ID: 's1' })
  })
})

describe('CLAUZ3_RESTRICTED_CHAT_NOTE', () => {
  it('names the clauz3 effect for each Orca command a restricted bot uses', () => {
    // A restricted bot told to run `orca orchestration reply` must find answer_request.
    for (const effect of ['answer_request(message_id, body)', 'bot_reply', 'item_add']) {
      expect(CLAUZ3_RESTRICTED_CHAT_NOTE).toContain(effect)
    }
  })
})
