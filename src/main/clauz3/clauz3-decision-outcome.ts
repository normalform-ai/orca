import type { Clauz3DecideResult } from '../../shared/clauz3/clauz3-approval-view'
import type { Clauz3DecisionResponse } from './clauz3-approval-service-client'

/** The card's outcome for the service's answer to a decision POST (200/404/409/400/other). */
export function decisionOutcome(
  decision: string,
  response: Clauz3DecisionResponse
): Clauz3DecideResult {
  if (response.ok) {
    return { ok: true, decision: String(response.body.decision ?? decision) }
  }
  if (response.status === 404) {
    return { ok: false, reason: 'gone', message: 'The request no longer exists.' }
  }
  if (response.status === 409) {
    return /already been decided/.test(response.detail)
      ? { ok: false, reason: 'decided', message: 'This request has already been decided.' }
      : changedAfterShown()
  }
  if (response.status === 400) {
    return {
      ok: false,
      reason: 'refused',
      message: response.detail || 'clauz3 refused this decision.'
    }
  }
  return unavailable(response.status)
}

export function changedAfterShown(): Clauz3DecideResult {
  return {
    ok: false,
    reason: 'changed',
    message: 'This request changed after it was shown. Review it again.'
  }
}

export function unavailable(status?: number): Clauz3DecideResult {
  return {
    ok: false,
    reason: 'unavailable',
    message:
      status === undefined
        ? 'The approval service could not be reached. Try again.'
        : `The approval service answered HTTP ${status}. Try again.`
  }
}
