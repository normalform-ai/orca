// The Claude launch part with `agent.session.before`'s restriction applied: Orca's own part builds
// the launch as always, then the restrictor replaces its tool surface. A restricted start without
// a restrictor returns no `restricted` mark, so the composition refuses it.
import type {
  ClaudeStructuredLaunch,
  ClaudeStructuredSdkOptions
} from '../claude/structured/launch/claude-structured-launch-resolution'
import type { StructuredAgentLaunchPartResolver } from '../runtime/agent-session/launch/structured-agent-launch-composition'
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

export function restrictedClaudeLaunchPart(
  part: StructuredAgentLaunchPartResolver<ClaudeStructuredLaunch>,
  restrict: ClaudeSessionRestrictor | undefined
): StructuredAgentLaunchPartResolver<ClaudeStructuredLaunch> {
  return async (basis, identity) => {
    const composed = await part(basis, identity)
    if (!basis.restriction || !restrict) {
      return composed
    }
    const { options, env } = await restrict({
      restriction: basis.restriction,
      sessionId: basis.record.sessionId,
      workspaceId: basis.record.location.workspaceId,
      cwd: await basis.launchDirectory(),
      env: composed.env,
      options: composed.launch.options
    })
    return { ...composed, env, launch: { ...composed.launch, options }, restricted: true }
  }
}
