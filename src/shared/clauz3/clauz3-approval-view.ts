/**
 * The clauz3 approval card as Orca displays it, built from a clauz3 approval-service record.
 * Field for field this follows clauz3's web card (`approvals/service.py` `_render_card`,
 * `approvals/descriptions.py` `render_guarantees`, `approvals/web/guarantees.js`), so a person
 * sees the same consent surface in Orca as in the browser. Pure: main builds it, the renderer and
 * (later) mobile only display it.
 */

import { describeClauz3Asker } from './clauz3-asker'

export type Clauz3CoverageStatus = 'covered' | 'recommended_gap' | 'silent_gap' | 'required_gap'

/** Severity rank, as clauz3's `_COVERAGE_SEVERITY`: gaps sort above covered; required is loudest. */
export const CLAUZ3_COVERAGE_SEVERITY: Record<Clauz3CoverageStatus, number> = {
  required_gap: 3,
  silent_gap: 2,
  recommended_gap: 1,
  covered: 0
}

/** Labels, as clauz3's `_COVERAGE_LABEL`. */
export const CLAUZ3_COVERAGE_LABEL: Record<Clauz3CoverageStatus, string> = {
  covered: 'covered',
  recommended_gap: 'recommended gap',
  silent_gap: 'no guarantees',
  required_gap: 'required missing'
}

/** Provenance rows of a resolved contract, in clauz3's order and wording. */
const PROVENANCE_FIELDS: readonly (readonly [label: string, key: string])[] = [
  ['Library namespace', 'library'],
  ['Recorded library origin', 'origin'],
  ['Recorded revision', 'revision'],
  ['Source file', 'source_file'],
  ['Source line', 'source_line'],
  ['Source file SHA-256', 'source_sha256'],
  ['Verified layer SHA-256', 'layer_sha256']
]

export type Clauz3GuaranteeView = {
  /** Stable list key within one card. */
  key: string
  /** The expression as the agent wrote it. */
  original: string
  /** What the card shows as code: the resolved call when the identity resolved, else `original`. */
  expression: string
  /** Library title, only for a resolved identity. */
  library: string | null
  mock: 'mock' | 'mixed' | null
  description: string | null
  /** Resolved contract symbol; null renders "Resolved identity not recorded." */
  symbol: string | null
  provenance: { label: string; value: string }[]
  sourceCode: string | null
  documentation: string | null
}

export type Clauz3CoverageView = {
  /** Stable list key within one card. */
  key: string
  domain: string
  status: string
  label: string
  severity: number
  /** Text after the label, e.g. ": used, but the agent stated no guarantee about it". */
  detail: string
  /** A gap is anything but covered; the card shows gaps as a warning above the buttons. */
  gap: boolean
}

export type Clauz3MockDeclarationsView = {
  /** "Includes simulated tools" when non-empty, else "Source inspection details". */
  declared: string[]
  errors: string[]
}

export type Clauz3ApprovalCardView = {
  /** One-time nonce main minted for this display; the only handle the renderer decides with. */
  cardId: string
  requestId: string
  target: string
  program: string
  programSha256: string
  programLineCount: number
  /** Who asked for this work, as the host attested it to clauz3 (C3): "Dana (member) via Slack
   *  channel"; null when the request carries no attested asker. */
  asker: string | null
  guarantees: Clauz3GuaranteeView[]
  coverage: Clauz3CoverageView[]
  mockDeclarations: Clauz3MockDeclarationsView | null
  proofs: { key: string; text: string }[]
  /** clauz3's `profile_error`: why this request cannot be remembered. */
  profileError: string | null
  profileEligible: boolean
  /** An automatic rule matched but automatic approvals are paused in this conversation. */
  approvalsPaused: boolean
  /** No run waits on the request any more (it gave up), so a decision would run nothing. */
  expired: boolean
  /** Why the card withholds its approve buttons; empty when the whole consent surface rendered. */
  approveBlockers: string[]
  session: Clauz3ApprovalSessionView
}

export type Clauz3ApprovalSessionView = {
  sessionId: string
  worktreeId: string | null
  /** `tabId:leafId` of the agent pane, when the launch reported it. */
  paneKey: string | null
  agent: string
}

/** Decisions a person may record from Orca's card, as on the wire (clauz3 `USER_DECISIONS`). */
export const CLAUZ3_PANEL_DECISIONS = [
  'approved_once',
  'rejected',
  'rejected_contract',
  'request_more'
] as const
export type Clauz3PanelDecision = (typeof CLAUZ3_PANEL_DECISIONS)[number]

export type Clauz3DecideArgs = {
  cardId: string
  decision: Clauz3PanelDecision
  /** "Always allow": remember this exact contract for this project (only when profileEligible). */
  remember?: boolean
  feedback?: string
}

export type Clauz3DecideResult =
  | { ok: true; decision: string }
  | {
      ok: false
      /** changed: the request differs from what was shown (or was already decided); reload it. */
      reason:
        | 'changed'
        | 'decided'
        | 'expired'
        | 'gone'
        | 'refused'
        | 'unknown-card'
        | 'unavailable'
      message: string
    }

export type Clauz3ApprovalsSnapshot = {
  cards: Clauz3ApprovalCardView[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function asList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}

/** First paragraph of a docstring, as clauz3 does when no generated sentence exists. */
function firstParagraph(doc: string): string | null {
  const trimmed = doc.trim()
  return trimmed ? (trimmed.split(/\n\s*\n/, 1)[0] ?? null) : null
}

/**
 * Guarantees as clauz3 renders them: resolved identities show library, call and symbol;
 * unresolved ones show the original expression and "Resolved identity not recorded."
 */
export function guaranteeViews(record: Record<string, unknown>): Clauz3GuaranteeView[] {
  const documentation = isRecord(record.contract_documentation) ? record.contract_documentation : {}
  const descriptions = isRecord(record.contract_descriptions) ? record.contract_descriptions : {}
  const identities = isRecord(record.contract_identities) ? record.contract_identities : {}
  return asList(record.guarantees).map((expression, position) => {
    const original = String(expression)
    const doc = documentation[original]
    const details = descriptions[original]
    const rawIdentity = identities[original]
    const identity = isRecord(rawIdentity) ? rawIdentity : {}
    const resolved = typeof identity.symbol === 'string' && typeof identity.call === 'string'
    const generated = isRecord(details) ? nonEmptyString(details.text) : null
    const mock = identity.mock === 'mock' || identity.mock === 'mixed' ? identity.mock : null
    return {
      key: `${position}:${original}`,
      original,
      expression: resolved ? String(identity.call) : original,
      library: resolved
        ? String(nonEmptyString(identity.title) ?? nonEmptyString(identity.library) ?? 'Library')
        : null,
      mock: resolved ? mock : null,
      description: generated ?? (typeof doc === 'string' ? firstParagraph(doc) : null),
      symbol: resolved ? String(identity.symbol) : null,
      provenance: resolved
        ? PROVENANCE_FIELDS.flatMap(([label, key]) =>
            identity[key] ? [{ label, value: String(identity[key]) }] : []
          )
        : [],
      sourceCode: resolved ? nonEmptyString(identity.source_code) : null,
      documentation: typeof doc === 'string' && doc ? doc : null
    }
  })
}

function coverageDetail(entry: Record<string, unknown>): string {
  const status = String(entry.status)
  const names = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : [])
  if (status === 'silent_gap') {
    return ': used, but the agent stated no guarantee about it'
  }
  if (status === 'required_gap') {
    const missing = names(entry.missing_required)
    return missing.length ? `: ${missing.join(', ')} not proved` : ''
  }
  if (status === 'recommended_gap') {
    const missing = names(entry.missing_recommended)
    return missing.length ? `: ${missing.join(', ')} not stated` : ''
  }
  return ''
}

function isCoverageStatus(status: string): status is Clauz3CoverageStatus {
  return Object.hasOwn(CLAUZ3_COVERAGE_SEVERITY, status)
}

/**
 * Coverage rows, loudest first, with clauz3's labels and details. A status Orca does not know
 * keeps its raw name and sorts with the loudest, so it is never shown as covered.
 */
export function coverageViews(value: unknown): Clauz3CoverageView[] {
  const entries = asList(value).map((item) => (isRecord(item) ? item : {}))
  const views = entries.map((entry, position) => {
    const status = String(entry.status ?? 'covered')
    const known = isCoverageStatus(status)
    return {
      key: `${position}:${String(entry.domain ?? '?')}`,
      domain: String(entry.domain ?? '?'),
      status,
      label: known ? CLAUZ3_COVERAGE_LABEL[status] : status,
      severity: known ? CLAUZ3_COVERAGE_SEVERITY[status] : CLAUZ3_COVERAGE_SEVERITY.required_gap,
      detail: coverageDetail(entry),
      gap: status !== 'covered'
    }
  })
  // Stable sort, as Python's: equal severities keep the service's order.
  return views
    .map((view, index) => ({ view, index }))
    .sort((a, b) => b.view.severity - a.view.severity || a.index - b.index)
    .map(({ view }) => view)
}

function mockDeclarationsView(value: unknown): Clauz3MockDeclarationsView | null {
  if (!isRecord(value)) {
    return null
  }
  const declared = asList(value.declared_mock).map(String)
  const errors = asList(value.errors).map(String)
  return declared.length || errors.length ? { declared, errors } : null
}

function proofSummary(value: unknown): string {
  if (isRecord(value)) {
    const name = value.name ?? 'unknown'
    const conclusion = value.conclusion ?? 'unknown'
    const description = value.description ?? ''
    return `${String(name)}: ${String(conclusion)} ${String(description)}`.trim()
  }
  return String(value)
}

const SHA256_HEX = /^[0-9a-f]{64}$/

/**
 * Why approving must not be offered: anything the card could not show in full, or a program
 * that does not hash to the `program_sha256` the receipt will bind. `programHash` is the
 * SHA-256 hex digest of the program text, computed by the caller (main).
 */
export function approveBlockers(record: Record<string, unknown>, programHash: string): string[] {
  const blockers: string[] = []
  if (typeof record.program !== 'string' || !record.program) {
    blockers.push('The program source is missing.')
  }
  const declared = record.program_sha256
  if (typeof declared !== 'string' || !SHA256_HEX.test(declared)) {
    blockers.push('The request has no valid program_sha256.')
  } else if (declared !== programHash) {
    blockers.push('The program does not match its program_sha256.')
  }
  if (record.guarantees !== undefined && !Array.isArray(record.guarantees)) {
    blockers.push('The guarantees could not be read.')
  }
  if (record.coverage !== undefined && !Array.isArray(record.coverage)) {
    blockers.push('The coverage could not be read.')
  }
  for (const entry of asList(record.coverage)) {
    const status = isRecord(entry) ? String(entry.status ?? 'covered') : null
    if (status === null || !isCoverageStatus(status)) {
      blockers.push(`Unknown coverage status: ${String(status)}.`)
    }
  }
  return blockers
}

/** Whether the service still waits on a person for this record. */
export function isPendingRecord(record: Record<string, unknown>): boolean {
  return !isRecord(record.approval) && (record.status === undefined || record.status === 'pending')
}

/** Build the card the renderer shows. Main supplies the nonce, the hash and the session. */
export function buildClauz3ApprovalCardView(args: {
  record: Record<string, unknown>
  cardId: string
  programHash: string
  session: Clauz3ApprovalSessionView
}): Clauz3ApprovalCardView {
  const { record } = args
  const program = typeof record.program === 'string' ? record.program : ''
  return {
    cardId: args.cardId,
    requestId: String(record.request_id ?? 'unknown'),
    target: String(record.target ?? 'main'),
    program,
    programSha256: typeof record.program_sha256 === 'string' ? record.program_sha256 : '',
    programLineCount: program ? program.replace(/\n$/, '').split('\n').length : 0,
    asker: describeClauz3Asker(record.asker),
    guarantees: guaranteeViews(record),
    coverage: coverageViews(record.coverage),
    mockDeclarations: mockDeclarationsView(record.library_mock_declarations),
    proofs: asList(record.proofs).map((proof, position) => ({
      key: String(position),
      text: proofSummary(proof)
    })),
    profileError: nonEmptyString(record.profile_error),
    profileEligible: record.profile_eligible === true,
    approvalsPaused: record.approvals_paused === true,
    expired: false,
    approveBlockers: approveBlockers(record, args.programHash),
    session: args.session
  }
}
