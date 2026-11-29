import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import {
  agentSessionMode,
  CLAUZ3_RESTRICTED_AGENTS,
  toClauz3RestrictedCommand,
  type AgentSessionModeSettings
} from '../../../../shared/agent-launch/restricted/clauz3-restricted-launch'

type AgentSpawnArgs = {
  launchAgent?: TuiAgent
  command?: string
}

/**
 * Rewrite an agent launch as a restricted clauz3 session when the agent's session mode asks for
 * it. Runs after `agent.launch.before`, so a plugin cannot undo it, and covers restores and
 * resumes too: those are refused rather than started outside clauz3. Fails closed: an agent or
 * command line clauz3 cannot wrap throws instead of launching natively.
 */
export function applyRestrictedSessionMode<Args extends AgentSpawnArgs>(
  args: Args,
  settings: AgentSessionModeSettings | undefined,
  platform: NodeJS.Platform = process.platform
): Args {
  const { launchAgent, command } = args
  if (
    !launchAgent ||
    !command ||
    agentSessionMode(settings?.agentSessionModes, launchAgent) !== 'clauz3-restricted'
  ) {
    return args
  }
  if (!CLAUZ3_RESTRICTED_AGENTS.includes(launchAgent)) {
    throw new Error(`clauz3 restricted sessions do not support ${launchAgent} yet`)
  }
  const wrapped = toClauz3RestrictedCommand(
    command,
    platform === 'win32' ? 'powershell' : 'posix',
    settings?.clauz3Command || undefined
  )
  if (!wrapped.ok) {
    throw new Error(`clauz3 restricted session refused: ${wrapped.error}`)
  }
  console.log(
    `[clauz3] restricted launch for ${launchAgent}; dropped Claude flags: ${wrapped.dropped.join(' ') || 'none'}`
  )
  return { ...args, command: wrapped.command }
}
