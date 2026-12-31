// The asker Orca attests to clauz3 for a bot's running turn, from Orca's own record of whom the turn
// acts for (bot-request-asker): never the model's say-so. The kind is the least trusted one the turn
// can claim, so an owner-only clauz3 policy rule never auto-approves work someone else asked for.
import { CONNECTOR_SOURCE_NAMES } from '../../shared/connectors/external-conversation-link'
import { distinctAskers, type BotRequestPerson } from '../../shared/bots/access/bot-acts-for'
import { clauz3AskerText, type Clauz3Asker } from '../../shared/clauz3/clauz3-asker'
import { turnActsForOwner, type BotActingTurn } from '../bots/access/bot-request-asker'

const PLACE_NAMES: Record<NonNullable<BotRequestPerson['placeKind']>, string> = {
  direct_message: 'DM',
  group_message: 'group DM',
  public_channel: 'channel',
  private_channel: 'private channel',
  channel: 'channel',
  issue: 'issue',
  pull_request: 'pull request'
}

function personVia(person: BotRequestPerson): string {
  const source = person.source === 'orca' ? 'Orca' : CONNECTOR_SOURCE_NAMES[person.source]
  return person.placeKind ? `${source} ${PLACE_NAMES[person.placeKind]}` : source
}

/**
 * The turn's asker, or null when Orca can't attest one (an unknown asker, a paired device it can't
 * place, or a message an agent's CLI sent): clauz3 then shows the request as not attested and no asker-scoped rule applies.
 */
export function clauz3AskerOfTurn(
  turn: Pick<
    BotActingTurn,
    | 'askers'
    | 'askedBy'
    | 'typedByOwner'
    | 'typedByAnother'
    | 'sentByAgentCli'
    | 'automationRun'
    | 'actingOnRequestId'
    | 'triggeredBy'
  >
): Clauz3Asker | null {
  if (turn.typedByAnother || turn.sentByAgentCli) {
    return null
  }
  if (turn.automationRun) {
    const event = turn.triggeredBy
    const via = event ? [event.source, event.event].filter(Boolean).join(' ') : undefined
    return {
      kind: 'automation',
      ...(clauz3AskerText(via) ? { via: clauz3AskerText(via) } : {})
    }
  }
  if (turn.actingOnRequestId) {
    // Another bot's request: whoever started its chain, the work reaches this bot from a bot.
    return { kind: 'bot' }
  }
  if (turnActsForOwner(turn)) {
    return { kind: 'owner' }
  }
  if (turn.askers.length === 0 || turn.askers.some((asker) => asker.kind === 'unknown')) {
    return null
  }
  const asked = distinctAskers(turn.askedBy.length ? turn.askedBy : turn.askers).filter(
    (asker): asker is BotRequestPerson => asker.kind === 'person'
  )
  const name = clauz3AskerText(asked.map((person) => person.name ?? person.userId).join(', '))
  const via = asked[0] ? personVia(asked[0]) : undefined
  return { kind: 'member', ...(name ? { name } : {}), ...(via ? { via } : {}) }
}
