import { useEffect, useMemo, useRef } from 'react'
import type { AgentSessionFailureFact } from '../../../../../../shared/agent-session/failures/agent-session-failure'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  sameAgentSessionFailureFact,
  agentSessionVisibleFailureFacts
} from '../../../../../../shared/agent-session/failures/agent-session-visible-failures'
import { structuredAgentSessionReplacedStartFailureRowIds } from '../../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import { rowsBesideStreamedText } from '../../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'
import { dispatchWasWithdrawn } from '../../../../../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'

const NO_FACTS: readonly AgentSessionFailureFact[] = []

/** Read start failures only while enabled; retain unchanged facts so streaming cannot rebuild delivery notices. */
export function useStructuredAgentSessionStartFailureFacts(
  items: readonly AgentJournalRenderItem[],
  enabled: boolean,
  submissions?: readonly AgentJournalSubmission[]
): readonly AgentSessionFailureFact[] {
  // Failures are status rows, so a streamed reply's text revision keeps the last scan.
  const rows = rowsBesideStreamedText(items)
  const facts = useMemo(() => {
    if (!enabled) {
      return NO_FACTS
    }
    const hiddenRows = submissions
      ? structuredAgentSessionReplacedStartFailureRowIds(rows, submissions)
      : undefined
    return agentSessionVisibleFailureFacts(rows, hiddenRows)
  }, [enabled, rows, submissions])
  const previousRef = useRef<readonly AgentSessionFailureFact[]>(NO_FACTS)
  const previous = previousRef.current
  const stable =
    previous.length === facts.length &&
    previous.every((fact, index) => sameAgentSessionFailureFact(fact, facts[index]))
      ? previous
      : facts
  useEffect(() => {
    previousRef.current = stable
  }, [stable])
  return stable
}

/** A structured chat's start failures: read once a queued message returned or a send was refused,
 *  and always for agents whose own start failures show as rows. */
export function useStructuredChatStartFailureFacts(
  controller: {
    journalItems: readonly AgentJournalRenderItem[]
    submissions: readonly AgentJournalSubmission[]
  },
  queuedCards: readonly { state: string }[],
  agent: string
): readonly AgentSessionFailureFact[] {
  const needsFailureFacts =
    queuedCards.some((card) => card.state === 'returned') ||
    controller.submissions.some(
      (submission) => submission.dispatchState === 'rejected' && !dispatchWasWithdrawn(submission)
    )
  return useStructuredAgentSessionStartFailureFacts(
    controller.journalItems,
    needsFailureFacts || agent === 'claude' || agent === 'antigravity',
    controller.submissions
  )
}
