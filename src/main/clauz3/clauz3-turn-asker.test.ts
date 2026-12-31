import { describe, expect, it } from 'vitest'
import type { BotRequestAsker, BotRequestPerson } from '../../shared/bots/access/bot-acts-for'
import { clauz3AskerOfTurn } from './clauz3-turn-asker'

const dana: BotRequestPerson = {
  kind: 'person',
  source: 'slack',
  userId: 'U1',
  name: 'Dana',
  workspaceId: 'T1',
  role: 'member',
  placeKind: 'public_channel'
}

function turn(
  askers: BotRequestAsker[],
  extra: Partial<Parameters<typeof clauz3AskerOfTurn>[0]> = {}
) {
  return { askers, askedBy: askers, actingOnRequestId: null, ...extra }
}

describe('clauz3AskerOfTurn', () => {
  it.each([
    ['the owner', turn([{ kind: 'owner' }]), { kind: 'owner' }],
    [
      'the owner typing in a member’s chat',
      turn([dana], { typedByOwner: true }),
      { kind: 'owner' }
    ],
    ['a member in Slack', turn([dana]), { kind: 'member', name: 'Dana', via: 'Slack channel' }],
    [
      'an owner and a member together: the member',
      turn([{ kind: 'owner' }, dana], { askedBy: [dana] }),
      { kind: 'member', name: 'Dana', via: 'Slack channel' }
    ],
    [
      'an automation, though it acts for the owner',
      turn([{ kind: 'owner' }], {
        automationRun: true,
        triggeredBy: { source: 'github', event: 'pull_request' }
      }),
      { kind: 'automation', via: 'github pull_request' }
    ],
    [
      'another bot’s request, though for the owner',
      turn([{ kind: 'owner' }], { actingOnRequestId: 'msg-1' }),
      { kind: 'bot' }
    ]
  ])('%s', (_label, input, expected) => {
    expect(clauz3AskerOfTurn(input)).toEqual(expected)
  })

  it.each([
    ['an unknown asker', turn([{ kind: 'unknown' }])],
    ['a member beside an unknown asker', turn([dana, { kind: 'unknown' }])],
    ['a paired device Orca cannot place', turn([{ kind: 'owner' }], { typedByAnother: true })],
    ['a message an agent’s CLI sent', turn([{ kind: 'owner' }], { sentByAgentCli: true })],
    ['no record at all', turn([])]
  ])('attests nobody for %s', (_label, input) => {
    expect(clauz3AskerOfTurn(input)).toBeNull()
  })
})
