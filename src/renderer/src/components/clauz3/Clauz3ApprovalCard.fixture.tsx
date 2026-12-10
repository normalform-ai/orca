import { defineFixture } from '../../component-fixtures/component-fixture'
import { buildClauz3ApprovalCardView } from '../../../../shared/clauz3/clauz3-approval-view'
import { Clauz3ApprovalCard } from './Clauz3ApprovalCard'

const PROGRAM = `from cz3tools.git import git
from cz3tools.gh import gh

# clauz3: git.only_push_to_branch("cmungall/fix-typo")
# clauz3: git.never_force_push()
# clauz3: gh.only_repo("normalform-ai/orca")
# clauz3: gh.only_draft_prs()


def main() -> None:
    git.push("origin", "cmungall/fix-typo")
    gh.pr_create(
        repo="normalform-ai/orca",
        title="Fix a typo in the README",
        draft=True,
    )
`

const SHA = '3f1c9a0b7e2d4c5f8a9b0c1d2e3f405162738495a6b7c8d9e0f1a2b3c4d5e6f7'

const record = {
  request_id: 'clr_3f1c9a0b7e2d',
  asker: { kind: 'member', name: 'Dana', via: 'Slack channel' },
  program_sha256: SHA,
  target: 'main',
  program: PROGRAM,
  guarantees: [
    'git.only_push_to_branch("cmungall/fix-typo")',
    'git.never_force_push()',
    'gh.only_repo("normalform-ai/orca")'
  ],
  contract_identities: {
    'git.only_push_to_branch("cmungall/fix-typo")': {
      symbol: 'cz3tools.git.contracts.only_push_to_branch',
      call: 'only_push_to_branch("cmungall/fix-typo")',
      library: 'git',
      title: 'Git',
      revision: '9c41d2e',
      source_line: 48
    },
    'gh.only_repo("normalform-ai/orca")': {
      symbol: 'cz3tools.gh.contracts.only_repo',
      call: 'only_repo("normalform-ai/orca")',
      library: 'gh',
      title: 'GitHub CLI',
      mock: 'mock'
    }
  },
  contract_descriptions: {
    'git.only_push_to_branch("cmungall/fix-typo")': {
      text: 'Pushes go only to the branch cmungall/fix-typo.'
    },
    'gh.only_repo("normalform-ai/orca")': { text: 'GitHub calls touch only normalform-ai/orca.' }
  },
  coverage: [
    { domain: 'git', status: 'covered' },
    {
      domain: 'gh',
      status: 'recommended_gap',
      missing_recommended: ['gh.only_draft_prs', 'gh.runs_at_most']
    }
  ],
  library_mock_declarations: { declared_mock: ['gh.pr_create'], errors: [] },
  proofs: [
    { name: 'git.never_force_push()', conclusion: 'proved', description: '' },
    { name: 'gh.only_repo("normalform-ai/orca")', conclusion: 'proved', description: '' }
  ],
  profile_eligible: true
}

const SHORT_PROGRAM = `from cz3tools.git import git


def main() -> None:
    git.push("origin", "cmungall/fix-typo")
`

const session = { sessionId: 's1', worktreeId: 'w1', paneKey: null, agent: 'claude' }

const view = (overrides: Record<string, unknown> = {}, hash = SHA) =>
  buildClauz3ApprovalCardView({
    record: { ...record, ...overrides },
    cardId: '5c2a4a9e-1111-4000-8000-000000000001',
    programHash: hash,
    session
  })

const decide = async () => ({ ok: true as const, decision: 'approved_once' })

export const pending = defineFixture({
  width: 440,
  render: () => <Clauz3ApprovalCard card={view()} onDecide={decide} armDelayMs={0} />
})

export const gapsAndProfileProblem = defineFixture({
  width: 440,
  render: () => (
    <Clauz3ApprovalCard
      card={view({
        program: SHORT_PROGRAM,
        guarantees: ['git.never_force_push()'],
        library_mock_declarations: null,
        coverage: [
          { domain: 'git', status: 'silent_gap' },
          { domain: 'gh', status: 'required_gap', missing_required: ['gh.read_only'] }
        ],
        profile_eligible: false,
        profile_error:
          'This verified contract requires approval each time; remembering its arguments is not supported.',
        approvals_paused: true
      })}
      onDecide={decide}
      armDelayMs={0}
    />
  )
})

export const cannotApprove = defineFixture({
  width: 440,
  render: () => (
    <Clauz3ApprovalCard
      card={view(
        {
          program: SHORT_PROGRAM,
          guarantees: ['git.never_force_push()'],
          library_mock_declarations: null
        },
        'f'.repeat(64)
      )}
      onDecide={decide}
      armDelayMs={0}
    />
  )
})
