import { useEffect, useSyncExternalStore } from 'react'
import type {
  Clauz3ApprovalCardView,
  Clauz3ApprovalsSnapshot
} from '../../../../shared/clauz3/clauz3-approval-view'

const EMPTY: readonly Clauz3ApprovalCardView[] = []

let cards: readonly Clauz3ApprovalCardView[] = EMPTY
let revealCardId: string | null = null
let started = false
const listeners = new Set<() => void>()

function publish(): void {
  for (const listener of listeners) {
    listener()
  }
}

function apply(snapshot: Clauz3ApprovalsSnapshot): void {
  cards = snapshot.cards.length ? snapshot.cards : EMPTY
  publish()
}

/** Subscribe once to main's pushes; card views are display-only and hold no secret. */
function start(): void {
  const api = window.api?.clauz3Approvals
  if (started || !api) {
    return
  }
  started = true
  api.onChanged(apply)
  api.onReveal(({ cardId }) => {
    revealCardId = cardId
    publish()
  })
  void api.list().then(apply)
}

function subscribe(listener: () => void): () => void {
  start()
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useClauz3ApprovalCards(): readonly Clauz3ApprovalCardView[] {
  return useSyncExternalStore(subscribe, () => cards)
}

export function useClauz3PendingCount(worktreeId: string): number {
  return useSyncExternalStore(subscribe, () =>
    cards.reduce((count, card) => count + (card.session.worktreeId === worktreeId ? 1 : 0), 0)
  )
}

export function useClauz3RevealCardId(): string | null {
  return useSyncExternalStore(subscribe, () => revealCardId)
}

export function consumeClauz3Reveal(cardId: string): void {
  if (revealCardId === cardId) {
    revealCardId = null
    publish()
  }
}

/** Ask for a card to be shown and focused (the sidebar badge, a notification click). */
export function requestClauz3Reveal(cardId: string): void {
  revealCardId = cardId
  publish()
}

// The chat panes whose approval dock is on screen, by pane key (a pane may mount twice briefly).
const shownChatPanes = new Map<string, number>()
let shownChatPaneKeys: ReadonlySet<string> = new Set()

function setShownChatPane(paneKey: string, delta: 1 | -1): void {
  const count = (shownChatPanes.get(paneKey) ?? 0) + delta
  if (count > 0) {
    shownChatPanes.set(paneKey, count)
  } else {
    shownChatPanes.delete(paneKey)
  }
  shownChatPaneKeys = new Set(shownChatPanes.keys())
  publish()
}

/** Marks a chat's pane as on screen while the calling component is mounted. */
export function useShownClauz3ChatPane(paneKey: string): void {
  useEffect(() => {
    setShownChatPane(paneKey, 1)
    return () => setShownChatPane(paneKey, -1)
  }, [paneKey])
}

export function useShownClauz3ChatPanes(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => shownChatPaneKeys)
}

/** Test and fixture seam: show these cards without a main process. */
export function setClauz3ApprovalCardsForFixture(next: Clauz3ApprovalCardView[]): void {
  started = true
  apply({ cards: next })
}
