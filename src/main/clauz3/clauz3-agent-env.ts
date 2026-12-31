// What a restricted agent's process may keep of its environment (DESIGN.md P9). Orca's own
// credentials and every other credential the host inherited from the user's login shell go to the
// trusted side only: the clauz3 bridge and runner, which Orca starts with the full environment and
// which run the proved programs. The agent keeps only what Claude needs to run and to reach its
// model: an allow-list, so a secret under a name nobody thought of (`PERSONAL_GH_PAT`) is dropped
// too, with a deny-list on top for credentials under allowed prefixes.
import { CLAUDE_AUTH_ENV_VARS } from '../claude-accounts/runtime-auth/environment'

/** What Claude needs from its environment: the process basics, locale, proxies and CA bundles,
 *  Claude's and Anthropic's own settings, and the clauz3 hand-off's `ENABLE_CLAUDEAI_MCP_SERVERS`. */
const ALLOWED_NAMES = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TMPDIR',
  'TERM',
  'COLORTERM',
  'LANG',
  'TZ',
  'PWD',
  'SHLVL',
  '__CF_USER_TEXT_ENCODING',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'ENABLE_CLAUDEAI_MCP_SERVERS',
  'MCP_TIMEOUT',
  'MCP_TOOL_TIMEOUT',
  'MAX_THINKING_TOKENS',
  'MAX_MCP_OUTPUT_TOKENS'
]
const ALLOWED_PREFIXES = ['LC_', 'XDG_', 'CLAUDE_', 'ANTHROPIC_', 'DISABLE_']

/** A cloud provider's own sign-in, kept whole when Claude is set to use that provider. */
export const PROVIDER_AGENT_ENV: readonly { when: string; prefixes: readonly string[] }[] = [
  { when: 'CLAUDE_CODE_USE_BEDROCK', prefixes: ['AWS_'] },
  { when: 'CLAUDE_CODE_USE_VERTEX', prefixes: ['CLOUD_ML_', 'VERTEX_', 'GOOGLE_', 'GCLOUD_'] }
]

/** Credentials and credential carriers under an allowed prefix, or whose names don't look like one. */
const STRIPPED_NAMES = [
  'SSH_AUTH_SOCK',
  'GIT_ASKPASS',
  'SSH_ASKPASS',
  // Orca's own Claude plugin folders (status hooks, agent view): not for a restricted agent.
  'CLAUDE_CODE_PLUGIN_DIRS',
  // A parent Claude Code's own messaging channel, when Orca runs under one.
  'CLAUDE_CODE_MESSAGING_SOCKET',
  // Lifts Claude's last permission checks.
  'CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS'
]

/** A name with a credential-shaped part: `SLACK_BOT_TOKEN`, `OPENAI_API_KEY`, `PERSONAL_GH_PAT`. */
const CREDENTIAL_PARTS =
  '(^|_)(TOKENS?|SECRETS?|PASSWORDS?|PASSWD|PASS|PW|PWD_HASH|PASSPHRASE|PAT|JWT|BEARER|OAUTH|API_?KEYS?|KEYS?|ACCESS_KEY|PRIVATE_KEY|SIGNING_KEY|CREDENTIALS?|CREDS|COOKIES?|AUTH|SESSION_KEY)(_|$)'

/** POSIX extended regular expressions (case-insensitive), shared with the terminal workers' shim
 *  (clauz3-agent-shim), which applies the same rule in `sh`. */
export const AGENT_ENV_ALLOW_PATTERN = [
  `^(${ALLOWED_NAMES.join('|')})$`,
  `^(${ALLOWED_PREFIXES.join('|')})`
].join('|')
export const HOST_CREDENTIAL_ENV_PATTERN = [
  `^(${STRIPPED_NAMES.join('|')})$`,
  CREDENTIAL_PARTS
].join('|')

/** The model's own sign-in (Orca's account layer sets these when it signs the agent in), and the
 *  spawn token: Orca's own liveness evidence for the child, which no Orca endpoint accepts. */
export const KEPT_AGENT_ENV: readonly string[] = [
  ...CLAUDE_AUTH_ENV_VARS,
  'ANTHROPIC_CUSTOM_HEADERS',
  'ORCA_AGENT_SESSION_SPAWN_TOKEN'
]

const ALLOWED = new RegExp(AGENT_ENV_ALLOW_PATTERN, 'i')
const CREDENTIAL = new RegExp(HOST_CREDENTIAL_ENV_PATTERN, 'i')

/** Whether a restricted agent's process may have this variable, given its whole environment. */
export function isAgentEnv(name: string, env: Readonly<Record<string, string>>): boolean {
  const upper = name.toUpperCase()
  if (KEPT_AGENT_ENV.includes(upper)) {
    return true
  }
  const provider = PROVIDER_AGENT_ENV.some(
    ({ when, prefixes }) => env[when] && prefixes.some((prefix) => upper.startsWith(prefix))
  )
  return provider || (ALLOWED.test(name) && !CREDENTIAL.test(name))
}

/** A restricted agent's environment: only what Claude needs, none of the host's credentials. */
export function withoutHostCredentials(env: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter(([name]) => isAgentEnv(name, env)))
}
