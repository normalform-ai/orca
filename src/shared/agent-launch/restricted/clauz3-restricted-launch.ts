import type { TuiAgent } from '../catalog/tui-agent'
import { findClaudeExecutableIndex } from '../startup/agent-resume-launch-command'
import {
  quoteStartupArg,
  tokenizeStartupCommand,
  type AgentStartupShell
} from '../startup/tui-agent-startup-shell'

/**
 * How Orca starts an agent CLI. `clauz3-restricted` runs it as a restricted clauz3 session
 * (https://github.com/normalform-ai/clauz3): native tools are off and the agent changes the
 * world only through proved programs a person approves in clauz3's approval page.
 */
export type AgentSessionMode = 'native' | 'clauz3-restricted'

export type AgentSessionModeSettings = {
  /** Per-agent session mode; absent means native for every agent. */
  agentSessionModes?: Partial<Record<TuiAgent, AgentSessionMode>>
  /** The clauz3 executable restricted sessions start; absent means `clauz3` on PATH. Lets a host
   *  pin a clauz3 build (for example a venv built from clauz3 main) without changing the global install. */
  clauz3Command?: string
}

/**
 * Approval policy every restricted worker starts with, relative to its worktree. The agents/orca
 * library (normalform-ai/clauz3-tools-agents) ships it: it auto-approves routine mail to the
 * worker's own coordinator (worker_done, status, questions) and nothing else. It proves things
 * only about the layers it names (agents/core, agents/orca, git, filesystem); a repo that selects
 * more layers must add a `no_*` clause for each. A missing file stops `clauz3 start`, so a repo
 * without the agents/orca library fails closed.
 */
export const CLAUZ3_WORKER_POLICY = '.clauz3/cz3tools/agents/orca/worker-approval-policy.json'

export const CLAUZ3_RESTRICTED_AGENTS: readonly TuiAgent[] = ['claude']

export type Clauz3LaunchResult =
  | { ok: true; command: string; dropped: string[] }
  | { ok: false; error: string }

/** Claude flags that take a value; their value must be skipped with the flag. */
const CLAUDE_VALUE_FLAGS = new Set([
  '--model',
  '--prefill',
  '--permission-mode',
  '--settings',
  '--session-id',
  '--resume',
  '-r',
  '--effort',
  '--append-system-prompt',
  '--system-prompt',
  '--mcp-config',
  '--plugin-dir',
  '--allowedTools',
  '--allowed-tools',
  '--disallowedTools',
  '--disallowed-tools',
  '--add-dir',
  '--agents',
  '--fallback-model',
  '--name'
])

/** Shell control tokens: a compound line could run something else beside the wrapped agent. */
const SHELL_CONTROL = /^(?:;|&&|\|\||\||&)$/

function flagName(token: string): string {
  const eq = token.indexOf('=')
  return eq === -1 ? token : token.slice(0, eq)
}

/**
 * Rewrite an Orca `claude …` launch line as `clauz3 start claude …`. Only the model and the
 * first prompt (`-- <text>` or `--prefill <text>`) carry over: clauz3 owns tools, permissions,
 * settings, hooks, MCP servers and the session id, so every other Claude flag is dropped and
 * reported in `dropped`. Leading tokens before `claude` (env prefixes) are kept. Every session
 * starts with {@link CLAUZ3_WORKER_POLICY}. `startArgs` are Orca's own `clauz3 start` options
 * (the approver-key handoff).
 */
export function toClauz3RestrictedCommand(
  command: string,
  shell: AgentStartupShell,
  clauz3Command = 'clauz3',
  startArgs: readonly string[] = []
): Clauz3LaunchResult {
  if (shell !== 'posix') {
    return { ok: false, error: 'clauz3 restricted sessions support macOS and Linux only' }
  }
  const parsed = tokenizeStartupCommand(command, shell)
  if (!parsed.ok) {
    return { ok: false, error: `cannot parse agent command: ${parsed.error}` }
  }
  const { tokens } = parsed
  if (tokens.some((token) => SHELL_CONTROL.test(token))) {
    return { ok: false, error: 'a compound agent command cannot run as a clauz3 session' }
  }
  const index = findClaudeExecutableIndex(tokens, shell)
  if (index === -1) {
    return { ok: false, error: 'the agent command does not start claude' }
  }
  let model: string | null = null
  let prompt: string | null = null
  const dropped: string[] = []
  const rest = tokens.slice(index + 1)
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i]
    if (token === '--') {
      const tail = rest.slice(i + 1).join(' ')
      prompt = tail || prompt
      break
    }
    const name = flagName(token)
    const inlineValue = name === token ? null : token.slice(name.length + 1)
    const takesValue = CLAUDE_VALUE_FLAGS.has(name)
    const value = takesValue ? (inlineValue ?? rest[++i] ?? null) : null
    if (name === '--model') {
      model = value
    } else if (name === '--prefill') {
      prompt = value
    } else if (name === '--resume' || name === '-r' || name === '--continue' || name === '-c') {
      return {
        ok: false,
        error: 'resuming a native Claude session would leave clauz3; use clauz3 resume'
      }
    } else if (!token.startsWith('-')) {
      prompt = rest.slice(i).join(' ')
      break
    } else {
      dropped.push(name)
    }
  }
  const argv = [
    clauz3Command,
    'start',
    'claude',
    '--policy',
    CLAUZ3_WORKER_POLICY,
    ...startArgs,
    ...(model ? ['--model', model] : []),
    ...(prompt ? ['--prompt', prompt] : [])
  ]
  return {
    ok: true,
    command: [...tokens.slice(0, index), ...argv].map((arg) => quoteWord(arg, shell)).join(' '),
    dropped
  }
}

const SAFE_WORD = /^[A-Za-z0-9_@%+:,./-]+$/
const ENV_ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s

/** Quote a word only when needed, keeping `NAME=value` an assignment rather than a command. */
function quoteWord(word: string, shell: AgentStartupShell): string {
  if (SAFE_WORD.test(word)) {
    return word
  }
  const assignment = ENV_ASSIGNMENT.exec(word)
  return assignment
    ? `${assignment[1]}=${quoteStartupArg(assignment[2], shell)}`
    : quoteStartupArg(word, shell)
}

/** The agent a PTY command starts when its spawn names none: a `claude` line is still Claude. */
export function restrictedAgentOfCommand(
  command: string,
  shell: AgentStartupShell
): TuiAgent | undefined {
  const parsed = tokenizeStartupCommand(command, shell)
  return parsed.ok && findClaudeExecutableIndex(parsed.tokens, shell) !== -1 ? 'claude' : undefined
}

/** Agents whose native chat Orca can run as a restricted clauz3 session (through
 *  `clauz3 start claude --embedded` and `agent.session.before`). */
export const CLAUZ3_STRUCTURED_RESTRICTED_AGENTS: readonly string[] = ['claude']

/**
 * Why a structured (native chat) session of `agent` must not start, or null when it may.
 * A restricted Claude chat runs restricted through `agent.session.before`, which decides at each
 * spawn; any other restricted agent refuses structured sessions (creates, resumes, restores, bots
 * and structured workers alike), and callers that only prefer chat fall back to a terminal agent,
 * which the PTY wrapper restricts. `canRestrictChat` false (a host without the seam) refuses
 * every restricted agent.
 */
export function clauz3StructuredLaunchRefusal(
  settings: AgentSessionModeSettings | null | undefined,
  agent: string,
  canRestrictChat = true
): string | null {
  const modes: Partial<Record<string, AgentSessionMode>> | undefined = settings?.agentSessionModes
  if (modes?.[agent] !== 'clauz3-restricted') {
    return null
  }
  if (canRestrictChat && CLAUZ3_STRUCTURED_RESTRICTED_AGENTS.includes(agent)) {
    return null
  }
  return (
    `${agent} runs as a restricted clauz3 session, and Orca can restrict only Claude chats. ` +
    `Structured chat sessions of ${agent} are refused; launch it as a terminal agent instead.`
  )
}

export function agentSessionMode(
  modes: Partial<Record<TuiAgent, AgentSessionMode>> | undefined,
  agent: TuiAgent
): AgentSessionMode {
  return modes?.[agent] ?? 'native'
}
