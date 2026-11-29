import { ShieldAlert } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import {
  requestClauz3Reveal,
  useClauz3ApprovalCards,
  useClauz3PendingCount
} from './clauz3-approvals-store'

/** Title-row mark for a workspace whose clauz3 session waits on a person; renders nothing otherwise. */
export function Clauz3ApprovalBadge({
  worktreeId
}: {
  worktreeId: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const count = useClauz3PendingCount(worktreeId)
  const cards = useClauz3ApprovalCards()
  if (count === 0) {
    return null
  }
  const label = t('clauz3.approvals.badge', '{{count}} clauz3 approval(s) waiting', { count })
  const first = cards.find((card) => card.session.worktreeId === worktreeId)
  return (
    // The click also reaches the card, which opens the workspace; the reveal then focuses the card.
    <button
      type="button"
      aria-label={label}
      title={label}
      data-clauz3-badge={count}
      onClick={() => first && requestClauz3Reveal(first.cardId)}
      className="inline-flex h-4 shrink-0 items-center gap-0.5 rounded-full bg-status-warning-background px-1 text-[10px] font-semibold text-status-warning-text"
    >
      <ShieldAlert className="size-3" aria-hidden="true" />
      {count}
    </button>
  )
}
