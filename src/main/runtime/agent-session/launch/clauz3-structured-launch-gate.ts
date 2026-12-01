import { clauz3StructuredLaunchRefusal } from '../../../../shared/agent-launch/restricted/clauz3-restricted-launch'
import type { AgentSessionModeSettings } from '../../../../shared/agent-launch/restricted/clauz3-restricted-launch'
import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { AgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'

/** Refuse creating a structured session of a clauz3-restricted agent, before any effect. */
export function assertStructuredCreateAllowed(
  settings: AgentSessionModeSettings | null | undefined,
  agent: string
): void {
  const refusal = clauz3StructuredLaunchRefusal(settings, agent)
  if (refusal) {
    throw agentSessionRefusalError(
      'structured_agent_session_unsupported',
      { reason: 'hostDisabled' },
      refusal
    )
  }
}

/** Refuse spawning a structured session's agent that nothing can restrict: the backstop for
 *  resumes, restores and queued starts, and for a host without `agent.session.before`
 *  (`canRestrictChat` false). Proves no process started. */
export function assertStructuredSpawnAllowed(
  settings: AgentSessionModeSettings | null | undefined,
  agent: string,
  canRestrictChat = false
): void {
  const refusal = clauz3StructuredLaunchRefusal(settings, agent, canRestrictChat)
  if (refusal) {
    throw new AgentSessionPreSpawnError(new Error(refusal), {
      reason: 'launchPreparationFailed',
      message: refusal
    })
  }
}
