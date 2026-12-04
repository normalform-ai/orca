import { describe, expect, it, vi } from 'vitest'

const spawnManaged = vi.hoisted(() =>
  vi.fn((_launch: unknown, _options: { inheritedEnv: Record<string, string> }) => ({
    child: { stdout: null, stderr: null }
  }))
)
vi.mock('../provider-process/managed-provider-process', () => ({
  spawnManagedProviderProcess: spawnManaged
}))
import { buildClaudeChildProcessEnv } from '../claude/child-process/claude-child-process-environment'
import { createClaudeCodeProcessSpawn } from '../claude/child-process/claude-agent-sdk-process-spawn'
import { isHostCredentialEnv, withoutHostCredentials } from './clauz3-agent-env'
import { SANDBOX_EXEC } from './clauz3-agent-sandbox'

// What a restricted chat's process environment looked like before P9: Orca's sealed identity and
// CLI routing, the hook server's token, a bot's relay key, and the user's login-shell secrets.
const HOST_ENV = {
  PATH: '/orca/cli/bin:/usr/bin',
  HOME: '/Users/me',
  LANG: 'en_US.UTF-8',
  CLAUDE_CONFIG_DIR: '/orca/claude-profiles/p/home',
  ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
  no_proxy: '127.0.0.1,localhost',
  ORCA_USER_DATA_PATH: '/orca',
  ORCA_CLI_COMMAND: '/orca/cli/bin/orca',
  ORCA_AGENT_SESSION_ID: 'chat-1',
  ORCA_STRUCTURED_SESSION: '1',
  ORCA_TERMINAL_HANDLE: 'structworker_1',
  ORCA_AGENT_HOOK_TOKEN: 'hook-secret',
  ORCA_AGENT_HOOK_PORT: '51234',
  ORCA_BOT_TOOLS_TOKEN: 'bot-secret',
  ORCA_MCP_TOKEN: 'mcp-secret',
  ORCA_AGENT_SESSION_TOOL_TOKEN: 'tool-secret',
  ORCA_PAIRING_CODE: '',
  ORCA_AGENT_SESSION_SPAWN_TOKEN: 'liveness',
  CLAUZ3_BOT_SLACK_TOKEN: 'xoxb-secret',
  CLAUZ3_APPROVAL_DECISION_TOKEN: 'decide',
  GH_TOKEN: 'ghp_secret',
  GITHUB_TOKEN: 'ghp_secret2',
  GH_ENTERPRISE_TOKEN: 'ghe_secret',
  GH_CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-other',
  SLACK_BOT_TOKEN: 'xoxb-2',
  LINEAR_API_KEY: 'lin_secret',
  OPENAI_API_KEY: 'sk-openai',
  AWS_SECRET_ACCESS_KEY: 'aws-secret',
  SSH_AUTH_SOCK: '/tmp/agent.sock',
  NPM_CONFIG__AUTH: 'npm',
  DB_PASSWORD: 'pw',
  CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/parent.sock',
  CLAUDE_CODE_MESSAGING_TOKEN: 'parent'
}

const AGENT_ENV = {
  PATH: '/orca/cli/bin:/usr/bin',
  HOME: '/Users/me',
  LANG: 'en_US.UTF-8',
  CLAUDE_CONFIG_DIR: '/orca/claude-profiles/p/home',
  ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
  no_proxy: '127.0.0.1,localhost',
  ORCA_AGENT_SESSION_SPAWN_TOKEN: 'liveness'
}

describe('withoutHostCredentials', () => {
  it("keeps only what Claude needs: no Orca routing, tokens or the shell's secrets", () => {
    expect(withoutHostCredentials(HOST_ENV)).toEqual(AGENT_ENV)
  })

  it.each([
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'CLAUDE_CODE_OAUTH_TOKEN',
    'AWS_BEARER_TOKEN_BEDROCK',
    'ANTHROPIC_CUSTOM_HEADERS'
  ])("keeps the model's own sign-in %s", (name) => {
    expect(isHostCredentialEnv(name)).toBe(false)
  })

  it.each(['TERM', 'TMPDIR', 'SHELL', 'USER', 'LC_ALL', 'TOKENIZERS_PARALLELISM', 'AUTHOR_NAME'])(
    'keeps the ordinary %s',
    (name) => {
      expect(isHostCredentialEnv(name)).toBe(false)
    }
  )

  it('matches names case-insensitively, as Windows does', () => {
    expect(isHostCredentialEnv('orca_user_data_path')).toBe(true)
    expect(isHostCredentialEnv('Gh_Token')).toBe(true)
  })
})

describe('buildClaudeChildProcessEnv for a restricted session', () => {
  it('strips what the seal and the inherited environment add back', () => {
    const env = buildClaudeChildProcessEnv(
      {
        ORCA_AGENT_SESSION_ID: 'chat-1',
        ORCA_USER_DATA_PATH: '/orca',
        HOME: '/Users/me'
      },
      {
        inheritedEnv: {
          PATH: '/usr/bin',
          GH_TOKEN: 'ghp',
          ORCA_CLI_COMMAND: '/orca/bin/orca'
        },
        platform: 'darwin',
        restricted: true
      }
    )
    expect(env).toEqual({ PATH: '/usr/bin', HOME: '/Users/me' })
  })

  it('leaves a native session as it was', () => {
    const env = buildClaudeChildProcessEnv(
      { ORCA_AGENT_SESSION_ID: 'chat-1' },
      { inheritedEnv: { GH_TOKEN: 'ghp' }, platform: 'darwin' }
    )
    expect(env).toEqual({ GH_TOKEN: 'ghp', ORCA_AGENT_SESSION_ID: 'chat-1' })
  })
})

describe('the Claude spawn of a restricted session', () => {
  it('spawns under the sandbox profile with none of the host credentials', () => {
    spawnManaged.mockClear()
    const spawner = createClaudeCodeProcessSpawn(undefined, 'darwin', {
      pathToClaudeCodeExecutable: '/bin/claude',
      restricted: { sandboxProfile: '(version 1)' }
    })
    spawner.spawn({
      command: '/bin/claude',
      args: ['--print'],
      cwd: '/',
      env: { PATH: '/usr/bin', GH_TOKEN: 'ghp', ORCA_USER_DATA_PATH: '/orca' },
      signal: new AbortController().signal
    })
    const [launch, options] = spawnManaged.mock.calls[0]!
    expect(launch).toEqual({
      command: SANDBOX_EXEC,
      args: ['-p', '(version 1)', '/bin/claude', '--print'],
      cwd: '/'
    })
    expect(options.inheritedEnv).toEqual({
      PATH: '/usr/bin',
      CLAUDE_CODE_ENTRYPOINT: expect.any(String)
    })
  })
})
