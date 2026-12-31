import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import {
  agentSessionMode,
  CLAUZ3_RESTRICTED_AGENTS,
  restrictedAgentOfCommand,
  toClauz3RestrictedCommand,
  type AgentSessionModeSettings
} from '../../../../shared/agent-launch/restricted/clauz3-restricted-launch'
import {
  prepareClauz3LaunchHandoff,
  type Clauz3LaunchHandoff
} from '../../../clauz3/clauz3-launch-handoff'
import { registerClauz3Session } from '../../../clauz3/clauz3-approvals'
import {
  prepareRestrictedAgentShim,
  type RestrictedAgentShim
} from '../../../clauz3/clauz3-agent-shim'
import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'
import { resolveSetupAgentSequenceLaunchCommand } from '../../../../shared/agent-launch/startup/setup-agent-sequencing'
import { quoteStartupArg } from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Clauz3SessionRegistration } from '../../../clauz3/clauz3-approval-broker'

type AgentSpawnArgs = {
  launchAgent?: TuiAgent
  command?: string
  cwd?: string
  env?: Record<string, string>
  worktreeId?: string
  tabId?: string
  leafId?: string
}

export type RestrictedSessionLaunchDeps = {
  prepareHandoff: (args: AgentSpawnArgs, agent: string) => Promise<Clauz3LaunchHandoff>
  registerSession: (registration: Clauz3SessionRegistration) => void
  reportHandoffFailure: (error: unknown) => void
  /** The `claude` shim that starts the agent without the host's credentials (clauz3-agent-shim). */
  prepareAgentShim: (args: AgentSpawnArgs) => Promise<RestrictedAgentShim>
}

const defaultDeps: RestrictedSessionLaunchDeps = {
  prepareHandoff: prepareClauz3LaunchHandoff,
  registerSession: registerClauz3Session,
  reportHandoffFailure: (error) =>
    console.error(
      `[clauz3] approver key handoff failed, so Orca will not offer approvals for this session (clauz3 needs --approver-key-fd, normalform-ai/clauz3#62): ${String(error)}`
    ),
  prepareAgentShim: (args) =>
    prepareRestrictedAgentShim({
      root: join(getProfileUserDataPath(), 'clauz3'),
      cwd: args.cwd || homedir(),
      env: { ...definedProcessEnv(), ...args.env }
    })
}

function definedProcessEnv(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)
  )
}

/** clauz3 runs the bridge (and the workers that run approved programs) itself, outside the agent,
 *  so the shim's filtered environment and sandbox reach the agent alone (normalform-ai/clauz3#78). */
const BRIDGE_OUTSIDE_AGENT = '--bridge-outside-agent'

/**
 * Rewrite an agent launch as a restricted clauz3 session when the agent's session mode asks for
 * it. Runs after `agent.launch.before`, so a plugin cannot undo it, and covers restores and
 * resumes too: those are refused rather than started outside clauz3. Fails closed: an agent or
 * command line clauz3 cannot wrap throws instead of launching natively. clauz3 hands its approver
 * key to main over a private pipe, so approvals happen in Orca's panel rather than a browser
 * page, and the key never enters the pty's env, argv or output.
 */
export async function applyRestrictedSessionMode<Args extends AgentSpawnArgs>(
  args: Args,
  settings: AgentSessionModeSettings | undefined,
  platform: NodeJS.Platform = process.platform,
  deps: RestrictedSessionLaunchDeps = defaultDeps
): Promise<Args> {
  const { command } = args
  const shell = platform === 'win32' ? 'powershell' : 'posix'
  // A spawn that names no agent (`terminal create --command claude`, a restore that lost its
  // agent) still starts Claude when its command, or the one waiting on its setup script, does.
  const started = resolveSetupAgentSequenceLaunchCommand(args.env ?? {}, command)
  const launchAgent =
    args.launchAgent ?? (started ? restrictedAgentOfCommand(started, shell) : undefined)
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
  // Refuse before minting anything, so a refused line leaves no session behind.
  const probe = toClauz3RestrictedCommand(command, shell)
  if (!probe.ok) {
    throw new Error(`clauz3 restricted session refused: ${probe.error}`)
  }
  const shim = await deps.prepareAgentShim(args)
  const handoff = await deps.prepareHandoff(args, launchAgent)
  const wrapped = toClauz3RestrictedCommand(
    command,
    shell,
    // Needs clauz3 with --approver-key-fd (normalform-ai/clauz3#62) and --bridge-outside-agent
    // (#78); an older clauz3 refuses the flag, so the launch fails closed.
    settings?.clauz3Command || undefined,
    [...handoff.startArgs, BRIDGE_OUTSIDE_AGENT]
  )
  if (!wrapped.ok) {
    throw new Error(`clauz3 restricted session refused: ${wrapped.error}`)
  }
  // A session is registered only once its key arrived: an unanswered handoff decides nothing.
  handoff.registration.then(deps.registerSession, deps.reportHandoffFailure)
  console.log(
    `[clauz3] restricted launch for ${launchAgent}; dropped Claude flags: ${wrapped.dropped.join(' ') || 'none'}`
  )
  // clauz3 keeps the pty's environment for itself and its bridge; the shim first on its PATH is
  // the `claude` it starts, which drops the host's credentials before the real Claude runs.
  const path = `PATH=${quoteStartupArg(shim.dir, 'posix')}:"$PATH"`
  return { ...args, command: `${path} ${wrapped.command} ${handoff.redirect}` }
}
