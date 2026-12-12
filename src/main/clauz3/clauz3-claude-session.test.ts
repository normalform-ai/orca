import { describe, expect, it, vi } from 'vitest'
import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk'
import { CLAUDE_STRUCTURED_BASE_OPTIONS } from '../claude/structured/launch/claude-structured-launch-resolution'
import { clauz3ClaudeSessionRestrictor } from './clauz3-claude-session'
import type { Clauz3EmbeddedSession } from './clauz3-embedded-session'

const SPEC = {
  sessionId: 'c3',
  mcpServerName: 'clauz3' as const,
  mcpServer: {
    command: '/venv/bin/python',
    args: ['-m', 'clauz3.sessions.tools', '/bots/dev'],
    env: { CLAUZ3_APPROVAL_TOKEN: 'submission-token-0123' }
  },
  allowedTools: ['mcp__clauz3__run'],
  settings: {},
  cliFlags: [],
  agentEnv: { ENABLE_CLAUDEAI_MCP_SERVERS: 'false' },
  envUnset: { prefixes: ['CLAUZ3_APPROVAL'], names: [] },
  minClaudeVersion: '2.1.283',
  instructions: ''
}

function session(): Clauz3EmbeddedSession {
  return {
    origin: 'http://127.0.0.1:1',
    key: 'decision',
    spec: SPEC,
    stop: vi.fn(),
    exited: new Promise(() => {})
  }
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only placed in options.
const SERVER = { type: 'sdk', name: 'clauz3', instance: {} } as McpSdkServerConfigWithInstance

describe('clauz3ClaudeSessionRestrictor', () => {
  it("starts the bridge with the trusted env and the chat's identity, and a bot's Slack through Orca", async () => {
    const startBridge = vi.fn(async () => ({ server: SERVER, stop: vi.fn() }))
    const restrict = clauz3ClaudeSessionRestrictor({
      clauz3Command: () => '/venv/bin/clauz3',
      start: async () => session(),
      register: () => {},
      startBridge,
      sessionIdentity: (sessionId) => ({ ORCA_AGENT_SESSION_ID: sessionId })
    })
    const result = await restrict({
      restriction: { mode: 'clauz3-restricted', botId: 'bot_1', policyPath: '/policy.json' },
      sessionId: 'chat-1',
      workspaceId: 'bot-home',
      cwd: '/bots/dev',
      env: { PATH: '/usr/bin', GH_TOKEN: 'ghp' },
      options: CLAUDE_STRUCTURED_BASE_OPTIONS
    })
    expect(startBridge).toHaveBeenCalledWith({
      name: 'clauz3',
      command: '/venv/bin/python',
      args: ['-m', 'clauz3.sessions.tools', '/bots/dev'],
      cwd: '/bots/dev',
      env: {
        ORCA_AGENT_SESSION_ID: 'chat-1',
        CLAUZ3_SLACK_BACKEND: 'orca',
        CLAUZ3_APPROVAL_TOKEN: 'submission-token-0123'
      }
    })
    // Claude gets the in-process server; the bridge's command and token never reach its options.
    expect(result.options.mcpServers).toEqual({ clauz3: SERVER })
    expect(JSON.stringify(result.options)).not.toContain('submission-token-0123')
  })
})
