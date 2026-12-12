import type { Clauz3ShownSnapshot } from './clauz3-shown-snapshot'
import type { Clauz3Asker } from '../../shared/clauz3/clauz3-asker'

export type Clauz3ServiceRecord = Record<string, unknown>

export type Clauz3ServiceFetch = (url: string, init?: RequestInit) => Promise<Response>

export type Clauz3DecisionPost = {
  decision: string
  remember: boolean
  feedback?: string
  shown: Clauz3ShownSnapshot
}

export type Clauz3DecisionResponse =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; status: number; detail: string }

const REQUEST_TIMEOUT_MS = 5_000

/**
 * Talks to one clauz3 approval service on localhost. Holds the session's decision token; only the
 * decision and asker POSTs send it. Lives in main only: nothing here is ever handed to a renderer.
 */
export class Clauz3ApprovalServiceClient {
  readonly #origin: string
  readonly #decisionToken: string
  readonly #fetch: Clauz3ServiceFetch

  constructor(origin: string, decisionToken: string, fetchImpl: Clauz3ServiceFetch = fetch) {
    this.#origin = origin
    this.#decisionToken = decisionToken
    this.#fetch = fetchImpl
  }

  async listRequests(): Promise<Clauz3ServiceRecord[]> {
    const response = await this.#fetch(`${this.#origin}/api/requests`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    })
    if (!response.ok) {
      throw new Error(`clauz3 approval service listed requests with HTTP ${response.status}`)
    }
    const body: unknown = await response.json()
    return Array.isArray(body)
      ? body.filter((item): item is Clauz3ServiceRecord => isRecord(item))
      : []
  }

  /** The current record, or null when the service no longer has it (404). */
  async getRequest(requestId: string): Promise<Clauz3ServiceRecord | null> {
    const response = await this.#fetch(
      `${this.#origin}/api/requests/${encodeURIComponent(requestId)}`,
      { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }
    )
    if (response.status === 404) {
      return null
    }
    if (!response.ok) {
      throw new Error(`clauz3 approval service read a request with HTTP ${response.status}`)
    }
    const body: unknown = await response.json()
    return isRecord(body) ? body : null
  }

  /**
   * Attests who asked for the work that follows (clauz3 C3, `POST /api/asker`); null clears it.
   * Throws when the service refuses, so the run it was set for never starts unattested. A service
   * without the route (before normalform-ai/clauz3#79) refuses with 404 or 405.
   */
  async setAsker(asker: Clauz3Asker | null): Promise<void> {
    const response = await this.#fetch(`${this.#origin}/api/asker`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.#decisionToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ asker }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    })
    if (!response.ok) {
      throw new Error(
        `the clauz3 approval service refused the attested asker (HTTP ${response.status}); ` +
          'it needs clauz3 with POST /api/asker (normalform-ai/clauz3#79)'
      )
    }
  }

  /**
   * Records a person's decision. `shown` rides along for clauz3 change C1, which re-checks it under
   * the receipt-signing lock; services before C1 ignore the field.
   */
  async postDecision(requestId: string, post: Clauz3DecisionPost): Promise<Clauz3DecisionResponse> {
    const response = await this.#fetch(
      `${this.#origin}/api/requests/${encodeURIComponent(requestId)}/decision`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.#decisionToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(post),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      }
    )
    const body: unknown = await response.json().catch(() => null)
    if (response.ok) {
      return { ok: true, body: isRecord(body) ? body : {} }
    }
    const detail = isRecord(body) && typeof body.detail === 'string' ? body.detail : ''
    return { ok: false, status: response.status, detail }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
