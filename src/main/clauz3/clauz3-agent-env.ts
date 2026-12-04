// What a restricted agent's process may keep of its environment (DESIGN.md P9). Orca's own
// credentials and every other credential the host inherited from the user's login shell go to the
// trusted side only: the clauz3 runner, which Orca starts with the full environment and which runs
// the proved programs. The agent keeps what Claude needs to run and to reach its model.
import { CLAUDE_AUTH_ENV_VARS } from '../claude-accounts/runtime-auth/environment'

/** Every Orca variable names Orca's runtime, CLI, hooks, relays or a session's identity. */
const STRIPPED_PREFIXES = ['ORCA_', 'CLAUZ3_'] as const

/** Credentials and credential carriers whose names don't look like one. */
const STRIPPED_NAMES = new Set([
  'SSH_AUTH_SOCK',
  'SSH_AGENT_PID',
  'GPG_AGENT_INFO',
  'GIT_ASKPASS',
  'SSH_ASKPASS',
  'SUDO_ASKPASS',
  'NETRC',
  'KUBECONFIG',
  'DOCKER_HOST',
  'DOCKER_CONFIG',
  'GH_HOST',
  'GH_REPO',
  'GH_CONFIG_DIR',
  'AWS_PROFILE',
  'AWS_SHARED_CREDENTIALS_FILE',
  'AWS_CONFIG_FILE',
  // A parent Claude Code's own messaging channel, when Orca runs under one.
  'CLAUDE_CODE_MESSAGING_SOCKET'
])

/** A name with a credential-shaped part: `SLACK_BOT_TOKEN`, `SSH_AUTH_SOCK`, `OPENAI_API_KEY`. */
const CREDENTIAL_NAME =
  /(^|_)(TOKENS?|SECRETS?|PASSWORDS?|PASSWD|PASS|PASSPHRASE|API_?KEYS?|ACCESS_KEY|PRIVATE_KEY|SIGNING_KEY|CREDENTIALS?|COOKIES?|AUTH|SESSION_KEY)(_|$)/i

/** The model's own sign-in (Orca's account layer sets these when it signs the agent in), and the
 *  spawn token: Orca's own liveness evidence for the child, which no Orca endpoint accepts. */
const KEPT_NAMES = new Set<string>([
  ...CLAUDE_AUTH_ENV_VARS,
  'ANTHROPIC_CUSTOM_HEADERS',
  'ORCA_AGENT_SESSION_SPAWN_TOKEN'
])

/** Whether a restricted agent's process must not have this variable. */
export function isHostCredentialEnv(name: string): boolean {
  const upper = name.toUpperCase()
  if (KEPT_NAMES.has(upper)) {
    return false
  }
  return (
    STRIPPED_PREFIXES.some((prefix) => upper.startsWith(prefix)) ||
    STRIPPED_NAMES.has(upper) ||
    CREDENTIAL_NAME.test(upper)
  )
}

/** A restricted agent's environment: everything but the host's credentials. */
export function withoutHostCredentials(env: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !isHostCredentialEnv(name)))
}
