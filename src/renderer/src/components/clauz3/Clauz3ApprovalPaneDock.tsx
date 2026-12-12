import { useState } from 'react'
import { createPortal } from 'react-dom'
import { toast } from 'sonner'
import { ChevronRight, ShieldAlert } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import type { Clauz3ApprovalCardView } from '../../../../shared/clauz3/clauz3-approval-view'
import { Clauz3ApprovalCard } from './Clauz3ApprovalCard'
import {
  consumeClauz3Reveal,
  useClauz3ApprovalCards,
  useClauz3RevealCardId,
  useShownClauz3ChatPanes,
  useShownClauz3ChatPane
} from './clauz3-approvals-store'

type DockPane = { id: number; leafId: string; container: HTMLElement }

/** Cards for one pane: its own session's, plus a workspace's unplaced ones in the active pane. */
export function cardsForPane(
  cards: readonly Clauz3ApprovalCardView[],
  worktreeId: string,
  paneKey: string,
  isActivePane: boolean
): Clauz3ApprovalCardView[] {
  return cards.filter((card) =>
    card.session.paneKey
      ? card.session.paneKey === paneKey
      : isActivePane && card.session.worktreeId === worktreeId
  )
}

/**
 * The approval dock beside an agent pane that is waiting on a person. Collapsible to a slim
 * "waiting for approval" strip, so the agent's terminal stays readable.
 */
export function Clauz3ApprovalPaneDock({
  cards
}: {
  cards: Clauz3ApprovalCardView[]
}): React.JSX.Element {
  const t = useTranslate()
  const revealCardId = useClauz3RevealCardId()
  // A pending reveal (badge or notification click) wins over the dock's own state until the
  // person next collapses or pages the dock.
  const revealIndex = cards.findIndex((card) => card.cardId === revealCardId)
  const revealed = revealIndex !== -1
  const [collapsedState, setCollapsed] = useState(false)
  const [indexState, setIndex] = useState(0)
  const collapsed = collapsedState && !revealed
  const index = revealed ? revealIndex : Math.min(indexState, cards.length - 1)
  const current = cards[index]
  const waiting = cards.filter((card) => !card.expired).length
  // An expired card waits on no one: say so rather than count it as waiting.
  const dockLabel = waiting
    ? t('clauz3.approvals.waitingCount', 'Waiting for approval ({{count}})', { count: waiting })
    : t('clauz3.approvals.expiredCount', 'Expired approval requests ({{count}})', {
        count: cards.length
      })
  const settle = (): void => {
    if (revealCardId) {
      consumeClauz3Reveal(revealCardId)
    }
  }

  if (collapsed) {
    return (
      <button
        type="button"
        data-clauz3-dock="collapsed"
        onClick={() => setCollapsed(false)}
        className="pointer-events-auto absolute top-2 right-2 z-50 flex items-center gap-1.5 rounded-md border border-status-warning-border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-md"
      >
        <ShieldAlert className="size-3.5 text-status-warning" aria-hidden="true" />
        {dockLabel}
      </button>
    )
  }
  return (
    <aside
      data-clauz3-dock="open"
      aria-label={t('clauz3.approvals.dockLabel', 'clauz3 approvals')}
      className="pointer-events-auto absolute inset-y-2 right-2 z-50 flex w-[min(440px,calc(100%-1rem))] flex-col gap-2"
    >
      <div className="flex items-center justify-between gap-2 rounded-md border border-status-warning-border bg-popover px-2.5 py-1 text-xs text-popover-foreground shadow-sm">
        <span className="flex items-center gap-1.5 font-medium">
          <ShieldAlert className="size-3.5 text-status-warning" aria-hidden="true" />
          {dockLabel}
        </span>
        <span className="flex items-center gap-1">
          {cards.length > 1 ? (
            <Button variant="ghost" size="xs" onClick={() => setIndex((index + 1) % cards.length)}>
              {t('clauz3.approvals.next', 'Next')} ({Math.min(index, cards.length - 1) + 1}/
              {cards.length})
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="xs"
            aria-label={t('clauz3.approvals.collapse', 'Collapse approvals')}
            onClick={() => {
              settle()
              setCollapsed(true)
            }}
          >
            <ChevronRight aria-hidden="true" />
          </Button>
        </span>
      </div>
      {current ? (
        <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto">
          <Clauz3ApprovalCard
            key={current.cardId}
            card={current}
            autoFocus={revealed}
            onDecide={async (args) => {
              const outcome = await window.api.clauz3Approvals.decide({
                ...args,
                cardId: current.cardId
              })
              // The card leaves as soon as main spends its id, so the outcome is reported here.
              if (outcome.ok) {
                toast.success(t('clauz3.approvals.savedToast', 'clauz3 decision saved.'))
              } else {
                toast.error(outcome.message)
              }
              return outcome
            }}
          />
        </div>
      ) : null}
    </aside>
  )
}

/** Portal each pane's waiting cards into that pane, beside its terminal. */
export function Clauz3ApprovalPanePortals({
  worktreeId,
  tabId,
  panes,
  activePaneId,
  isActive
}: {
  worktreeId: string
  tabId: string
  panes: readonly DockPane[]
  activePaneId: number | null
  isActive: boolean
}): React.JSX.Element | null {
  const cards = useClauz3ApprovalCards()
  if (!isActive || cards.length === 0) {
    return null
  }
  return (
    <>
      {panes.map((pane) => {
        const paneCards = cardsForPane(
          cards,
          worktreeId,
          `${tabId}:${pane.leafId}`,
          pane.id === activePaneId
        )
        return paneCards.length
          ? createPortal(
              <Clauz3ApprovalPaneDock cards={paneCards} />,
              pane.container,
              `clauz3-approvals-${pane.id}`
            )
          : null
      })}
    </>
  )
}

/**
 * Cards for a visible chat: its own, plus those of its workspace whose own chat is not on screen.
 * A bot's automation run or another bot's request runs in a chat no one has open; its card would
 * otherwise wait unseen until it expired.
 */
export function cardsForChat(
  cards: readonly Clauz3ApprovalCardView[],
  paneKey: string,
  worktreeId: string | null,
  shownPanes: ReadonlySet<string>
): Clauz3ApprovalCardView[] {
  return cards.filter(
    (card) =>
      card.session.paneKey === paneKey ||
      (worktreeId !== null &&
        card.session.worktreeId === worktreeId &&
        !(card.session.paneKey && shownPanes.has(card.session.paneKey)))
  )
}

/** The approval dock inside a native chat (a restricted chat or bot), keyed by the chat's pane. */
export function Clauz3ChatApprovalDock({
  paneKey,
  worktreeId
}: {
  paneKey: string
  /** The chat's workspace (a bot's home): cards of its chats that are not on screen show here. */
  worktreeId: string | null
}): React.JSX.Element | null {
  useShownClauz3ChatPane(paneKey)
  const shownPanes = useShownClauz3ChatPanes()
  const cards = cardsForChat(useClauz3ApprovalCards(), paneKey, worktreeId, shownPanes)
  return cards.length > 0 ? <Clauz3ApprovalPaneDock cards={cards} /> : null
}
