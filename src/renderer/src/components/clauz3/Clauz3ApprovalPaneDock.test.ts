import { describe, expect, it } from 'vitest'
import type { Clauz3ApprovalCardView } from '../../../../shared/clauz3/clauz3-approval-view'
import { cardsForChat } from './Clauz3ApprovalPaneDock'

function card(cardId: string, worktreeId: string, paneKey: string | null): Clauz3ApprovalCardView {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: cardsForChat reads only cardId and session.
  return { cardId, session: { sessionId: cardId, worktreeId, paneKey, agent: 'claude' } } as never
}

describe('cardsForChat', () => {
  const home = 'folder:bot-home'
  const cards = [
    card('own', home, 'chat:open'),
    card('automation', home, 'chat:background'),
    card('other-open', home, 'chat:also-open'),
    card('other-bot', 'folder:elsewhere', 'chat:hidden')
  ]

  it("shows its own cards and its workspace's cards whose chat is not on screen", () => {
    const shown = new Set(['chat:open', 'chat:also-open'])
    expect(cardsForChat(cards, 'chat:open', home, shown).map((c) => c.cardId)).toEqual([
      'own',
      'automation'
    ])
  })

  it('leaves a card to its own chat once that chat is on screen', () => {
    const shown = new Set(['chat:open', 'chat:also-open', 'chat:background'])
    expect(cardsForChat(cards, 'chat:open', home, shown).map((c) => c.cardId)).toEqual(['own'])
  })

  it('without a workspace shows only its own cards', () => {
    expect(cardsForChat(cards, 'chat:open', null, new Set()).map((c) => c.cardId)).toEqual(['own'])
  })
})
