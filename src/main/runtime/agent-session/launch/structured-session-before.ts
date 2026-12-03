// `agent.session.before`: the structured-session sibling of `agent.launch.before`. Every structured
// start (a chat, a bot's chat or background run, a structured worker; create, resume or restore)
// asks it how the session may run before any process starts.
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { ReadOnlySessionMode } from '../../../bots/bot-look-around-policy'
import { AgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'

export type StructuredSessionBeforeInput = {
  agent: string
  record: AgentSessionRecord
  /** A bot's Look around or tidy-up run; null for every other session. */
  readOnly: ReadOnlySessionMode | null
}

/** A restricted session's tool surface is only what the restriction supplies. */
export type StructuredSessionRestriction = {
  mode: 'clauz3-restricted'
  /** The bot whose chat this is; null for a plain chat or structured worker. */
  botId: string | null
  /** Main-written approval policy for the session; null uses the worker policy in the worktree. */
  policyPath: string | null
}

export type StructuredSessionDecision =
  | { kind: 'native' }
  /** Nothing starts: the reason is the launch's pre-spawn error. */
  | { kind: 'refuse'; reason: string }
  | { kind: 'restricted'; restriction: StructuredSessionRestriction }

export type StructuredSessionBefore = (
  input: StructuredSessionBeforeInput
) => Promise<StructuredSessionDecision>

/** Ask `agent.session.before` how this start may run: its restriction, or null to run natively.
 *  A refusal rejects with a pre-spawn error, so no process starts. */
export async function structuredSessionRestriction(
  sessionBefore: StructuredSessionBefore | undefined,
  input: StructuredSessionBeforeInput
): Promise<StructuredSessionRestriction | null> {
  const decision = await sessionBefore?.(input)
  if (!decision || decision.kind === 'native') {
    return null
  }
  if (decision.kind === 'refuse') {
    throw structuredSessionRefusal(decision.reason)
  }
  return decision.restriction
}

export function structuredSessionRefusal(message: string): AgentSessionPreSpawnError {
  return new AgentSessionPreSpawnError(new Error(message), {
    reason: 'launchPreparationFailed',
    message
  })
}
