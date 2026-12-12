// The Claude launch part with `agent.session.before`'s restriction applied: Orca's own part builds
// the launch as always, then the restrictor replaces its tool surface. A restricted start without
// a restrictor returns no `restricted` mark, so the composition refuses it.
import type {
  ClaudeStructuredLaunch,
  ClaudeStructuredSdkOptions
} from '../claude/structured/launch/claude-structured-launch-resolution'
import type { StructuredAgentLaunchPartResolver } from '../runtime/agent-session/launch/structured-agent-launch-composition'
import { agentSandboxPathsFor, agentSandboxProfile } from './clauz3-agent-sandbox'
import type { StructuredSessionRestriction } from '../runtime/agent-session/launch/structured-session-before'

export type ClaudeSessionRestrictor = (input: {
  restriction: StructuredSessionRestriction
  sessionId: string
  workspaceId: string
  cwd: string
  /** The agent's environment; the restriction's own processes start with it. */
  env: Record<string, string>
  options: ClaudeStructuredSdkOptions
}) => Promise<{ options: ClaudeStructuredSdkOptions; env: Record<string, string> }>

/** The sandbox profile a restricted agent runs under, or null where Orca has none (not macOS). */
export type AgentSandboxResolver = (input: {
  cwd: string
  claudeConfigDir: string
  env: Readonly<Record<string, string>>
}) => Promise<string | null>

export const hostAgentSandbox: AgentSandboxResolver = async (input) =>
  process.platform === 'darwin' ? agentSandboxProfile(await agentSandboxPathsFor(input)) : null

export function restrictedClaudeLaunchPart(
  part: StructuredAgentLaunchPartResolver<ClaudeStructuredLaunch>,
  restrict: ClaudeSessionRestrictor | undefined,
  sandbox: AgentSandboxResolver = hostAgentSandbox
): StructuredAgentLaunchPartResolver<ClaudeStructuredLaunch> {
  return async (basis, identity) => {
    const composed = await part(basis, identity)
    if (!basis.restriction || !restrict) {
      return composed
    }
    const cwd = await basis.launchDirectory()
    const { options, env } = await restrict({
      restriction: basis.restriction,
      sessionId: basis.record.sessionId,
      workspaceId: basis.record.location.workspaceId,
      cwd,
      env: composed.env,
      options: composed.launch.options
    })
    // The restriction's own processes start with the full environment. The agent's child is
    // spawned without the host's credentials, whatever the seal and the inherited env add later,
    // and on macOS under a sandbox that keeps it out of Orca's and the user's credential files.
    // Its clauz3 session ends with this run, so it never moves to the terminal daemon either.
    const restricted = {
      sandboxProfile: await sandbox({
        cwd,
        claudeConfigDir: composed.launch.claudeConfigDir,
        env: composed.env
      })
    }
    return {
      ...composed,
      env,
      launch: { ...composed.launch, options, restricted, appBoundGrants: true },
      restricted: true
    }
  }
}
