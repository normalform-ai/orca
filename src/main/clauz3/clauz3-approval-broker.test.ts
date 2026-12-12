import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Clauz3ApprovalBroker } from './clauz3-approval-broker'

const TOKEN = 'decision-token-for-tests-0123456789abcdef'
const PROGRAM = 'from cz3tools.gh import gh\n\ndef main():\n    gh.pr_create(draft=True)\n'

function request(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const program = typeof overrides.program === 'string' ? overrides.program : PROGRAM
  const sha = createHash('sha256').update(program).digest('hex')
  return {
    request_id: `clr_${sha.slice(0, 12)}`,
    program_sha256: sha,
    target: 'main',
    program,
    guarantees: ['gh.only_draft_prs()'],
    coverage: [{ domain: 'gh', status: 'covered' }],
    proofs: [{ name: 'gh.only_draft_prs()', conclusion: 'proved', description: '' }],
    status: 'pending',
    ...overrides
  }
}

/** A loopback stand-in for clauz3's approval service, with its 401/404/409/400 behaviour. */
class FakeService {
  records = new Map<string, Record<string, unknown>>()
  posts: { auth: string | undefined; body: Record<string, unknown> }[] = []
  /** Mimic clauz3 C1: re-check `shown` against the record under the decision lock. */
  checksShown = false
  /** Runs when a decision arrives, before the service looks at it: another tab, a record edit. */
  beforeDecision: ((record: Record<string, unknown>) => void) | null = null
  server: Server = createServer((req, res) => void this.handle(req, res))

  async listen(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve))
    const address = this.server.address()
    return `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
  }

  add(record: Record<string, unknown>): Record<string, unknown> {
    this.records.set(String(record.request_id), record)
    return record
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    const url = req.url ?? ''
    if (req.method === 'GET' && url === '/api/requests') {
      return send(200, [...this.records.values()])
    }
    const get = /^\/api\/requests\/([^/]+)$/.exec(url)
    if (req.method === 'GET' && get) {
      const record = this.records.get(decodeURIComponent(get[1]))
      return record ? send(200, record) : send(404, { detail: 'request not found' })
    }
    const post = /^\/api\/requests\/([^/]+)\/decision$/.exec(url)
    if (req.method === 'POST' && post) {
      let raw = ''
      for await (const chunk of req) {
        raw += chunk
      }
      const body: Record<string, unknown> = JSON.parse(raw)
      this.posts.push({ auth: req.headers.authorization, body })
      if (req.headers.authorization !== `Bearer ${TOKEN}`) {
        return send(401, { detail: 'missing or invalid approver credential' })
      }
      const record = this.records.get(decodeURIComponent(post[1]))
      if (!record) {
        return send(404, { detail: 'request not found' })
      }
      this.beforeDecision?.(record)
      if (body.remember === true && record.profile_eligible !== true) {
        return send(400, { detail: 'this request cannot be remembered' })
      }
      if (record.approval) {
        return send(409, { detail: 'this request has already been decided' })
      }
      const shown: Record<string, unknown> =
        body.shown !== null && typeof body.shown === 'object' ? { ...body.shown } : {}
      if (
        this.checksShown &&
        Object.entries(shown).some(
          ([key, value]) => JSON.stringify(record[key] ?? null) !== JSON.stringify(value)
        )
      ) {
        return send(409, {
          detail: 'this request changed after it was shown; review it in the web UI'
        })
      }
      record.approval = { decision: body.decision, request_id: record.request_id }
      record.status = body.decision === 'approved_once' ? 'approved' : 'denied'
      return send(200, record.approval)
    }
    send(404, { detail: 'not found' })
  }
}

describe('Clauz3ApprovalBroker', () => {
  let service: FakeService
  let origin: string
  let broker: Clauz3ApprovalBroker
  let requested: string[]

  beforeEach(async () => {
    service = new FakeService()
    origin = await service.listen()
    requested = []
    broker = new Clauz3ApprovalBroker({
      changed: () => {},
      requested: (card) => requested.push(card.requestId)
    })
    broker.registerSession({
      origin,
      decisionToken: TOKEN,
      worktreeId: 'wt-1',
      paneKey: 'tab-1:00000000-0000-4000-8000-000000000001',
      agent: 'claude'
    })
  })

  afterEach(async () => {
    await new Promise((resolve) => service.server.close(resolve))
  })

  async function shownCard() {
    await broker.poll()
    const [card] = broker.snapshot().cards
    expect(card).toBeDefined()
    return card
  }

  it('never puts the decision token or the service origin in what the renderer sees', async () => {
    service.add(request())
    await broker.poll()
    const sent = JSON.stringify(broker.snapshot())
    expect(sent).not.toContain(TOKEN)
    expect(sent).not.toContain(origin)
    expect(requested).toHaveLength(1)
  })

  it('binds a decision to the snapshot main showed, sent with the token only on the POST', async () => {
    const record = service.add(request())
    const card = await shownCard()
    const result = await broker.decide({ cardId: card.cardId, decision: 'approved_once' })
    expect(result).toEqual({ ok: true, decision: 'approved_once' })
    expect(service.posts).toHaveLength(1)
    const [{ auth, body }] = service.posts
    expect(auth).toBe(`Bearer ${TOKEN}`)
    expect(body).toMatchObject({
      decision: 'approved_once',
      remember: false,
      shown: {
        request_id: record.request_id,
        program: PROGRAM,
        program_sha256: record.program_sha256,
        guarantees: record.guarantees,
        coverage: record.coverage,
        profile_error: null
      }
    })
  })

  it('spends a card id: a replay cannot decide again or reach another request', async () => {
    service.add(request())
    const card = await shownCard()
    await broker.decide({ cardId: card.cardId, decision: 'rejected' })
    const replay = await broker.decide({ cardId: card.cardId, decision: 'approved_once' })
    expect(replay).toMatchObject({ ok: false, reason: 'unknown-card' })
    expect(service.posts).toHaveLength(1)
    const forged = await broker.decide({
      cardId: '7f1d1a6e-0000-4000-8000-000000000000',
      decision: 'approved_once'
    })
    expect(forged).toMatchObject({ ok: false, reason: 'unknown-card' })
  })

  it('refuses a card whose request changed after display, without posting', async () => {
    const record = service.add(request())
    const card = await shownCard()
    record.guarantees = ['gh.runs_at_most(5)']
    const result = await broker.decide({ cardId: card.cardId, decision: 'approved_once' })
    expect(result).toMatchObject({ ok: false, reason: 'changed' })
    expect(service.posts).toHaveLength(0)
  })

  it('shows the attested asker, and binds the decision to it (C3)', async () => {
    const record = service.add(request({ asker: { kind: 'member', name: 'Dana', via: 'Slack' } }))
    const card = await shownCard()
    expect(card.asker).toBe('Dana (member) via Slack')
    // Re-attributed after display: the card no longer shows what the person would approve.
    record.asker = { kind: 'owner' }
    const result = await broker.decide({ cardId: card.cardId, decision: 'approved_once' })
    expect(result).toMatchObject({ ok: false, reason: 'changed' })
    expect(service.posts).toHaveLength(0)
  })

  it('shows a card as expired while no run waits on it, and live again when one does', async () => {
    let awaiting = true
    broker.registerSession({
      origin,
      decisionToken: TOKEN,
      worktreeId: 'wt-1',
      paneKey: 'tab-1:00000000-0000-4000-8000-000000000001',
      agent: 'claude',
      awaitingRun: () => awaiting
    })
    service.add(request())
    const card = await shownCard()
    expect(card.expired).toBe(false)
    // The run that submitted it gave up (approval_expired): nothing would run on a decision.
    awaiting = false
    await broker.poll()
    const [expired] = broker.snapshot().cards
    expect(expired).toMatchObject({ cardId: card.cardId, expired: true })
    const result = await broker.decide({ cardId: card.cardId, decision: 'approved_once' })
    expect(result).toMatchObject({ ok: false, reason: 'expired' })
    expect(service.posts).toHaveLength(0)
    // The agent resubmits the same program: a run waits again, and the card is live.
    awaiting = true
    await broker.poll()
    expect(broker.snapshot().cards).toMatchObject([{ cardId: card.cardId, expired: false }])
    awaiting = false
    await broker.poll()
    expect(broker.dismiss(card.cardId)).toBe(true)
    expect(broker.snapshot().cards).toHaveLength(0)
  })

  it('never dismisses a card still waiting on a person', async () => {
    service.add(request())
    const card = await shownCard()
    expect(broker.dismiss(card.cardId)).toBe(false)
    expect(broker.snapshot().cards).toHaveLength(1)
  })

  it('shows no card for a request no run waits on when Orca first sees it', async () => {
    broker.registerSession({
      origin,
      decisionToken: TOKEN,
      worktreeId: 'wt-1',
      paneKey: 'tab-1:00000000-0000-4000-8000-000000000001',
      agent: 'claude',
      awaitingRun: () => false
    })
    service.add(request())
    await broker.poll()
    expect(broker.snapshot().cards).toHaveLength(0)
  })

  it('maps a 409 for a request decided between re-read and POST to decided', async () => {
    service.add(request())
    const card = await shownCard()
    service.beforeDecision = (record) => {
      record.approval = { decision: 'rejected' }
    }
    expect(await broker.decide({ cardId: card.cardId, decision: 'approved_once' })).toMatchObject({
      ok: false,
      reason: 'decided'
    })
  })

  it('maps a 409 from a service that re-checks shown (clauz3 C1) to changed', async () => {
    service.checksShown = true
    const record = service.add(request())
    const card = await shownCard()
    service.beforeDecision = (current) => {
      current.coverage = [{ domain: 'gh', status: 'silent_gap' }]
    }
    expect(await broker.decide({ cardId: card.cardId, decision: 'approved_once' })).toMatchObject({
      ok: false,
      reason: 'changed'
    })
    expect(record.approval).toBeUndefined()
  })

  it('maps a request that disappeared to gone', async () => {
    service.add(request())
    const card = await shownCard()
    service.records.clear()
    expect(await broker.decide({ cardId: card.cardId, decision: 'rejected' })).toMatchObject({
      ok: false,
      reason: 'gone'
    })
  })

  it('surfaces a 400 from the service as refused with its detail', async () => {
    service.add(request({ profile_eligible: true }))
    const card = await shownCard()
    expect(card.profileEligible).toBe(true)
    // The service's own view changed in a way the card does not show: only the service knows.
    service.beforeDecision = (current) => {
      current.profile_eligible = false
    }
    const result = await broker.decide({
      cardId: card.cardId,
      decision: 'approved_once',
      remember: true
    })
    expect(result).toMatchObject({ ok: false, reason: 'refused' })
    expect(!result.ok && result.message).toMatch(/cannot be remembered/)
  })

  it('withholds approval when the program does not hash to program_sha256', async () => {
    service.add(request({ program_sha256: 'a'.repeat(64), request_id: 'clr_tampered' }))
    const card = await shownCard()
    expect(card.approveBlockers).toEqual(['The program does not match its program_sha256.'])
    const result = await broker.decide({ cardId: card.cardId, decision: 'approved_once' })
    expect(result).toMatchObject({ ok: false, reason: 'refused' })
    expect(service.posts).toHaveLength(0)
  })

  it('offers Always allow only for profile-eligible requests', async () => {
    service.add(request())
    const card = await shownCard()
    const result = await broker.decide({
      cardId: card.cardId,
      decision: 'approved_once',
      remember: true
    })
    expect(result).toMatchObject({ ok: false, reason: 'refused' })
    expect(service.posts).toHaveLength(0)
  })

  it('drops a session whose service has gone away', async () => {
    service.add(request())
    await broker.poll()
    expect(broker.snapshot().cards).toHaveLength(1)
    await new Promise((resolve) => service.server.close(resolve))
    service.server = createServer()
    await broker.poll()
    expect(broker.snapshot().cards).toHaveLength(0)
    expect(broker.hasSessions()).toBe(false)
  })

  it('keeps a session whose service answers slowly (a loaded host)', async () => {
    let slow = false
    const slowBroker = new Clauz3ApprovalBroker(
      { changed: () => {}, requested: () => {} },
      {
        fetch: async (url, init) => {
          if (slow) {
            throw Object.assign(new Error('The operation timed out.'), { name: 'TimeoutError' })
          }
          return fetch(url, init)
        }
      }
    )
    slowBroker.registerSession({
      origin,
      decisionToken: TOKEN,
      worktreeId: 'wt-1',
      paneKey: 'tab-1:00000000-0000-4000-8000-000000000002',
      agent: 'claude'
    })
    service.add(request())
    await slowBroker.poll()
    slow = true
    await slowBroker.poll()
    expect(slowBroker.hasSessions()).toBe(true)
    expect(slowBroker.snapshot().cards).toHaveLength(1)
  })
})
