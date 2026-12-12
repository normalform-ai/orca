import type { Clauz3ApprovalCardView } from '../../shared/clauz3/clauz3-approval-view'
import { Clauz3ApprovalBroker, type Clauz3SessionRegistration } from './clauz3-approval-broker'

// clauz3's service has no push channel yet: poll quickly while requests come and go, back off
// while nothing changes, and stop once no restricted session is left.
const FAST_POLL_MS = 1_000
const SLOW_POLL_MS = 8_000

export type Clauz3ApprovalSink = {
  changed: () => void
  requested: (card: Clauz3ApprovalCardView) => void
}

let sink: Clauz3ApprovalSink | null = null
let broker: Clauz3ApprovalBroker | null = null
let timer: ReturnType<typeof setTimeout> | null = null

/** The host's one broker. Its decide path is reachable only from the window IPC in clauz3-approval-window. */
export function getClauz3ApprovalBroker(): Clauz3ApprovalBroker {
  broker ??= new Clauz3ApprovalBroker({
    changed: () => sink?.changed(),
    requested: (card) => sink?.requested(card)
  })
  return broker
}

export function setClauz3ApprovalSink(next: Clauz3ApprovalSink | null): void {
  sink = next
}

/** Track a restricted launch's approval service and poll it while any session lives. */
export function registerClauz3Session(registration: Clauz3SessionRegistration): void {
  getClauz3ApprovalBroker().registerSession(registration)
  if (timer) {
    clearTimeout(timer)
  }
  schedulePoll(FAST_POLL_MS)
}

function schedulePoll(delayMs: number): void {
  timer = setTimeout(() => {
    void getClauz3ApprovalBroker()
      .poll()
      .then((changed) => {
        timer = null
        if (getClauz3ApprovalBroker().hasSessions()) {
          schedulePoll(changed ? FAST_POLL_MS : Math.min(delayMs * 2, SLOW_POLL_MS))
        }
      })
  }, delayMs)
  timer.unref?.()
}
