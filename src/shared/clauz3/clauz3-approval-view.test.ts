import { describe, expect, it } from 'vitest'
import { approveBlockers, coverageViews, guaranteeViews } from './clauz3-approval-view'

// Expectations are clauz3's own text: approvals/service.py `_render_coverage` / `_coverage_detail`.
describe('coverageViews (parity with clauz3 _render_coverage)', () => {
  it('orders by severity, keeps service order on ties, and uses clauz3 labels and details', () => {
    const rows = coverageViews([
      { domain: 'fs', status: 'covered' },
      {
        domain: 'slack',
        status: 'recommended_gap',
        missing_recommended: ['slack.messages_at_most']
      },
      { domain: 'git', status: 'silent_gap' },
      { domain: 'gh', status: 'required_gap', missing_required: ['gh.only_repo', 'gh.read_only'] },
      { domain: 'web', status: 'silent_gap' }
    ])
    expect(rows.map((row) => `${row.domain} — ${row.label}${row.detail}`)).toEqual([
      'gh — required missing: gh.only_repo, gh.read_only not proved',
      'git — no guarantees: used, but the agent stated no guarantee about it',
      'web — no guarantees: used, but the agent stated no guarantee about it',
      'slack — recommended gap: slack.messages_at_most not stated',
      'fs — covered'
    ])
    expect(rows.map((row) => row.gap)).toEqual([true, true, true, true, false])
  })

  it('never presents an unknown status as covered', () => {
    const [row] = coverageViews([{ domain: 'x', status: 'brand_new_gap' }])
    expect(row).toMatchObject({ label: 'brand_new_gap', gap: true, severity: 3 })
  })
})

describe('guaranteeViews (parity with clauz3 render_guarantees)', () => {
  it('shows a resolved identity with library, call and symbol, and an unresolved one as written', () => {
    const [resolved, unresolved] = guaranteeViews({
      guarantees: ['gh.only_repo("a/b")', 'git.never_force_push()'],
      contract_identities: {
        'gh.only_repo("a/b")': {
          symbol: 'cz3tools.gh.contracts.only_repo',
          call: 'only_repo("a/b")',
          library: 'gh',
          title: 'GitHub',
          mock: 'mock',
          revision: 'abc123',
          source_line: 12
        }
      },
      contract_descriptions: { 'gh.only_repo("a/b")': { text: 'Only touches a/b.' } },
      contract_documentation: { 'git.never_force_push()': 'Never force pushes.\n\nDetails here.' }
    })
    expect(resolved).toMatchObject({
      expression: 'only_repo("a/b")',
      library: 'GitHub',
      mock: 'mock',
      description: 'Only touches a/b.',
      symbol: 'cz3tools.gh.contracts.only_repo',
      provenance: [
        { label: 'Library namespace', value: 'gh' },
        { label: 'Recorded revision', value: 'abc123' },
        { label: 'Source line', value: '12' }
      ]
    })
    expect(unresolved).toMatchObject({
      expression: 'git.never_force_push()',
      library: null,
      symbol: null,
      description: 'Never force pushes.'
    })
  })
})

describe('approveBlockers', () => {
  const sha = 'b'.repeat(64)
  it('blocks approval when the program cannot be bound or shown in full', () => {
    expect(approveBlockers({ program: 'x', program_sha256: sha, coverage: [] }, sha)).toEqual([])
    expect(approveBlockers({ program: 'x', program_sha256: sha }, 'c'.repeat(64))).toEqual([
      'The program does not match its program_sha256.'
    ])
    expect(approveBlockers({ program: '', program_sha256: 'short' }, '')).toEqual([
      'The program source is missing.',
      'The request has no valid program_sha256.'
    ])
    expect(
      approveBlockers({ program: 'x', program_sha256: sha, coverage: [{ status: 'odd' }] }, sha)
    ).toEqual(['Unknown coverage status: odd.'])
  })
})
