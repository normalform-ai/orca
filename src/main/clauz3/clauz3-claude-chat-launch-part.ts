import type { ClaudeStructuredLaunch } from '../claude/structured/launch/claude-structured-launch-resolution'
import { withClaudeWorkspaceTrust } from '../claude/structured/launch/claude-structured-workspace-trust'
import type { StructuredAgentSessionRuntimeDeps } from '../runtime/agent-session/installation/structured-agent-session-runtime-contract'
import type { StructuredAgentLaunchPartResolver } from '../runtime/agent-session/launch/structured-agent-launch-composition'
import { restrictedClaudeLaunchPart } from './clauz3-claude-restricted-part'

/** A Claude chat's launch part: workspace trust, then `agent.session.before`'s restriction. */
export function claudeChatLaunchPart(
  part: StructuredAgentLaunchPartResolver<ClaudeStructuredLaunch>,
  deps: Pick<StructuredAgentSessionRuntimeDeps, 'workspaceTrust' | 'restrictClaudeSession'>
): StructuredAgentLaunchPartResolver<ClaudeStructuredLaunch> {
  return restrictedClaudeLaunchPart(
    withClaudeWorkspaceTrust(part, deps.workspaceTrust),
    deps.restrictClaudeSession
  )
}
