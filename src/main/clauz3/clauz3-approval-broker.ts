import { createHash, randomUUID } from 'node:crypto'
import { changedAfterShown, decisionOutcome, unavailable } from './clauz3-decision-outcome'
import {
  buildClauz3ApprovalCardView,
  CLAUZ3_PANEL_DECISIONS,
  isPendingRecord,
  type Clauz3ApprovalCardView,
  type Clauz3ApprovalSessionView,
  type Clauz3ApprovalsSnapshot,
  type Clauz3DecideArgs,
  type Clauz3DecideResult
} from '../../shared/clauz3/clauz3-approval-view'
import {
  Clauz3ApprovalServiceClient,
  type Clauz3ServiceFetch,
  type Clauz3ServiceRecord
} from './clauz3-approval-service-client'
import {
  shownFieldsChanged,
  takeShownSnapshot,
  type Clauz3ShownSnapshot
} from './clauz3-shown-snapshot'

export type Clauz3SessionRegistration = {
  /** Loopback origin of the session's approval service, e.g. http://127.0.0.1:41234. */
  origin: string
  decisionToken: string
  worktreeId: string | null
  paneKey: string | null
  agent: string
  /** Whether a run of this session is waiting on its request now (the chat's bridge proxy
   *  knows). Absent, every pending request counts as awaited. */
  awaitingRun?: () => boolean
}

type Session = {
  view: Clauz3ApprovalSessionView
  client: Clauz3ApprovalServiceClient
  awaitingRun: (() => boolean) | undefined
  registeredAt: number
  reached: boolean
}

type Card = {
  sessionId: string
  requestId: string
  snapshot: Clauz3ShownSnapshot
  view: Clauz3ApprovalCardView
}

export type Clauz3BrokerEvents = {
  /** The set of cards changed; send the renderer a fresh snapshot. */
  changed: () => void
  /** A request reached a person for the first time; notify (summary only). */
  requested: (card: Clauz3ApprovalCardView) => void
}

/** A service that never answers this long after launch is treated as gone. */
const STARTUP_GRACE_MS = 120_000
const MAX_FEEDBACK_LENGTH = 4_000

export function programSha256(program: unknown): string {
  return typeof program === 'string'
    ? createHash('sha256').update(program, 'utf8').digest('hex')
    : ''
}

/**
 * Main-process owner of every restricted session's approval service. It alone holds decision
 * tokens, polls the services, hands the renderer display-only card views keyed by one-time card
 * ids, and turns a card id plus a decision into a POST bound to the exact snapshot it displayed.
 */
export class Clauz3ApprovalBroker {
  readonly #sessions = new Map<string, Session>()
  readonly #cards = new Map<string, Card>()
  readonly #notified = new Set<string>()
  readonly #events: Clauz3BrokerEvents
  readonly #fetch: Clauz3ServiceFetch | undefined
  readonly #now: () => number
  #polling: Promise<boolean> | null = null

  constructor(
    events: Clauz3BrokerEvents,
    options: { fetch?: Clauz3ServiceFetch; now?: () => number } = {}
  ) {
    this.#events = events
    this.#fetch = options.fetch
    this.#now = options.now ?? Date.now
  }

  registerSession(registration: Clauz3SessionRegistration): string {
    if (registration.paneKey) {
      for (const [id, session] of this.#sessions) {
        if (session.view.paneKey === registration.paneKey) {
          this.#endSession(id)
        }
      }
    }
    const sessionId = randomUUID()
    this.#sessions.set(sessionId, {
      view: {
        sessionId,
        worktreeId: registration.worktreeId,
        paneKey: registration.paneKey,
        agent: registration.agent
      },
      client: new Clauz3ApprovalServiceClient(
        registration.origin,
        registration.decisionToken,
        this.#fetch
      ),
      registeredAt: this.#now(),
      reached: false,
      awaitingRun: registration.awaitingRun
    })
    return sessionId
  }

  hasSessions(): boolean {
    return this.#sessions.size > 0
  }

  /** What the renderer may see: card views only, never origins or tokens. */
  snapshot(): Clauz3ApprovalsSnapshot {
    return { cards: [...this.#cards.values()].map((card) => card.view) }
  }

  /** One poll of every service; concurrent callers share the same pass. */
  /** Resolves true when the set of cards changed. */
  poll(): Promise<boolean> {
    this.#polling ??= this.#pollAll().finally(() => {
      this.#polling = null
    })
    return this.#polling
  }

  async #pollAll(): Promise<boolean> {
    let changed = false
    await Promise.all(
      [...this.#sessions.keys()].map(async (sessionId) => {
        changed = (await this.#pollSession(sessionId)) || changed
      })
    )
    if (changed) {
      this.#events.changed()
    }
    return changed
  }

  async #pollSession(sessionId: string): Promise<boolean> {
    const session = this.#sessions.get(sessionId)
    if (!session) {
      return false
    }
    let records: Clauz3ServiceRecord[]
    try {
      records = await session.client.listRequests()
    } catch (error) {
      // A slow answer (a loaded host) is not an exit: ask again on the next poll.
      if (error instanceof Error && error.name === 'TimeoutError') {
        return false
      }
      // A service that answered before and now refuses has exited with its clauz3 session.
      if (session.reached || this.#now() - session.registeredAt > STARTUP_GRACE_MS) {
        return this.#endSession(sessionId)
      }
      return false
    }
    session.reached = true
    return this.#reconcile(sessionId, session, records)
  }

  #reconcile(sessionId: string, session: Session, records: Clauz3ServiceRecord[]): boolean {
    let changed = false
    const pending = new Map<string, Clauz3ServiceRecord>()
    for (const record of records) {
      if (typeof record.request_id === 'string' && isPendingRecord(record)) {
        pending.set(record.request_id, record)
      }
    }
    // No run waits on this session's requests (the one that submitted gave up): a decision would
    // run nothing, so its cards show as expired until a run waits again (the agent resubmits).
    const expired = session.awaitingRun !== undefined && !session.awaitingRun()
    for (const [cardId, card] of this.#cards) {
      if (card.sessionId !== sessionId) {
        continue
      }
      const record = pending.get(card.requestId)
      if (record && shownFieldsChanged(card.snapshot, record).length === 0) {
        pending.delete(card.requestId)
        if (card.view.expired !== expired) {
          card.view = { ...card.view, expired }
          changed = true
        }
        continue
      }
      // Decided, withdrawn or changed: a changed request gets a new card id below.
      this.#cards.delete(cardId)
      changed = true
    }
    for (const [requestId, record] of expired ? [] : pending) {
      const view = this.#mintCard(sessionId, session.view, requestId, record)
      changed = true
      const notifyKey = `${sessionId}\0${requestId}`
      if (!this.#notified.has(notifyKey)) {
        this.#notified.add(notifyKey)
        this.#events.requested(view)
      }
    }
    return changed
  }

  #mintCard(
    sessionId: string,
    sessionView: Clauz3ApprovalSessionView,
    requestId: string,
    record: Clauz3ServiceRecord
  ): Clauz3ApprovalCardView {
    const cardId = randomUUID()
    const snapshot = takeShownSnapshot(record)
    // Build from the frozen snapshot, so the view and the bound fields cannot disagree.
    const shownRecord: Record<string, unknown> = { ...snapshot }
    const view = buildClauz3ApprovalCardView({
      record: shownRecord,
      cardId,
      programHash: programSha256(snapshot.program),
      session: sessionView
    })
    this.#cards.set(cardId, { sessionId, requestId, snapshot, view })
    return view
  }

  #endSession(sessionId: string): boolean {
    this.#sessions.delete(sessionId)
    let changed = false
    for (const [cardId, card] of this.#cards) {
      if (card.sessionId === sessionId) {
        this.#cards.delete(cardId)
        changed = true
      }
    }
    for (const key of this.#notified) {
      if (key.startsWith(`${sessionId}\0`)) {
        this.#notified.delete(key)
      }
    }
    return changed
  }

  /**
   * Record a person's decision for the card they saw. The renderer names only the card id; the
   * request id, the token and the `shown` fields all come from main's own snapshot. A card id is
   * spent by the attempt, so a replayed or forged call cannot decide twice or decide another
   * request; a still-pending request comes back on the next poll under a new card id.
   */
  /** Drop an expired card the person has seen; a card still awaiting a decision stays. */
  dismiss(cardId: string): boolean {
    const card = this.#cards.get(cardId)
    if (!card?.view.expired) {
      return false
    }
    this.#cards.delete(cardId)
    this.#events.changed()
    return true
  }

  async decide(args: Clauz3DecideArgs): Promise<Clauz3DecideResult> {
    const card = this.#cards.get(args.cardId)
    if (!card) {
      return {
        ok: false,
        reason: 'unknown-card',
        message: 'This approval card is out of date. It will reload.'
      }
    }
    if (card.view.expired) {
      return {
        ok: false,
        reason: 'expired',
        message: 'This request expired: its run stopped waiting, so nothing would run.'
      }
    }
    const session = this.#sessions.get(card.sessionId)
    if (!session) {
      this.#cards.delete(args.cardId)
      return { ok: false, reason: 'gone', message: 'The agent session has ended.' }
    }
    if (!CLAUZ3_PANEL_DECISIONS.some((decision) => decision === args.decision)) {
      return { ok: false, reason: 'refused', message: `Unknown decision ${String(args.decision)}.` }
    }
    const approving = args.decision === 'approved_once'
    if (approving && card.view.approveBlockers.length > 0) {
      return { ok: false, reason: 'refused', message: card.view.approveBlockers.join(' ') }
    }
    const remember = args.remember === true
    if (remember && !card.view.profileEligible) {
      return { ok: false, reason: 'refused', message: 'This request cannot be remembered.' }
    }
    this.#cards.delete(args.cardId)
    this.#events.changed()
    const result = await this.#decideCard(session, card, args.decision, remember, args.feedback)
    void this.poll()
    return result
  }

  async #decideCard(
    session: Session,
    card: Card,
    decision: string,
    remember: boolean,
    rawFeedback: string | undefined
  ): Promise<Clauz3DecideResult> {
    const feedback =
      typeof rawFeedback === 'string' && rawFeedback.trim()
        ? rawFeedback.trim().slice(0, MAX_FEEDBACK_LENGTH)
        : undefined
    let current: Clauz3ServiceRecord | null
    try {
      // TEMPORARY until clauz3 C1: the HTTP decision endpoint does not yet re-check `shown`, so
      // main re-reads the record and refuses a stale card itself. C1 closes the remaining race.
      current = await session.client.getRequest(card.requestId)
    } catch {
      return unavailable()
    }
    if (!current) {
      return { ok: false, reason: 'gone', message: 'The request no longer exists.' }
    }
    if (!isPendingRecord(current)) {
      return { ok: false, reason: 'decided', message: 'This request has already been decided.' }
    }
    if (shownFieldsChanged(card.snapshot, current).length > 0) {
      return changedAfterShown()
    }
    let response
    try {
      response = await session.client.postDecision(card.requestId, {
        decision,
        remember,
        ...(feedback ? { feedback } : {}),
        shown: card.snapshot
      })
    } catch {
      return unavailable()
    }
    return decisionOutcome(decision, response)
  }
}
