// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Clauz3ApprovalCardView } from '../../../../shared/clauz3/clauz3-approval-view'
import { Clauz3ApprovalCard, CLAUZ3_APPROVE_ARM_DELAY_MS } from './Clauz3ApprovalCard'

// The grammar's wasm can't load here.
vi.mock('@/components/native-chat/markdown/code/NativeChatHighlightedCode', () => ({
  NativeChatHighlightedCode: ({ code }: { code: string }) => code
}))

function card(overrides: Partial<Clauz3ApprovalCardView> = {}): Clauz3ApprovalCardView {
  return {
    cardId: '5c2a4a9e-1111-4000-8000-000000000001',
    requestId: 'clr_0123456789ab',
    target: 'main',
    program: 'print(1)\n',
    programSha256: 'a'.repeat(64),
    programLineCount: 2,
    asker: 'Dana (member) via Slack channel',
    expired: false,
    guarantees: [],
    coverage: [],
    mockDeclarations: null,
    proofs: [],
    profileError: null,
    profileEligible: true,
    approvalsPaused: false,
    approveBlockers: [],
    session: { sessionId: 's', worktreeId: 'w', paneKey: null, agent: 'claude' },
    ...overrides
  }
}

const approve = (container: HTMLElement) =>
  container.querySelector<HTMLButtonElement>('[data-clauz3-decision="approved_once"]')

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('keeps approve inert until the arm delay passes, and re-arms when the card changes', () => {
  const onDecide = vi.fn()
  const { container, rerender } = render(<Clauz3ApprovalCard card={card()} onDecide={onDecide} />)
  expect(approve(container)?.disabled).toBe(true)
  act(() => vi.advanceTimersByTime(CLAUZ3_APPROVE_ARM_DELAY_MS))
  expect(approve(container)?.disabled).toBe(false)
  rerender(
    <Clauz3ApprovalCard
      card={card({ cardId: '5c2a4a9e-1111-4000-8000-000000000002' })}
      onDecide={onDecide}
    />
  )
  expect(approve(container)?.disabled).toBe(true)
})

it('ignores script-dispatched clicks and keys: only a person decides', () => {
  const onDecide = vi.fn()
  const { container } = render(<Clauz3ApprovalCard card={card()} onDecide={onDecide} />)
  act(() => vi.advanceTimersByTime(CLAUZ3_APPROVE_ARM_DELAY_MS))
  fireEvent.click(approve(container)!)
  fireEvent.keyDown(container.querySelector('[data-clauz3-card]')!, {
    key: 'Enter',
    metaKey: true,
    ctrlKey: true
  })
  fireEvent.click(container.querySelector('[data-clauz3-decision="rejected"]')!)
  expect(onDecide).not.toHaveBeenCalled()
})

it('offers no approve or always-allow when anything could not be shown, and always-allow only when eligible', () => {
  const blocked = render(
    <Clauz3ApprovalCard
      card={card({ approveBlockers: ['The program does not match its program_sha256.'] })}
      onDecide={vi.fn()}
      armDelayMs={0}
    />
  )
  expect(approve(blocked.container)).toBeNull()
  expect(blocked.container.querySelector('[data-clauz3-decision="always"]')).toBeNull()
  expect(blocked.container.querySelector('[data-clauz3-decision="rejected"]')).not.toBeNull()
  blocked.unmount()

  const ineligible = render(
    <Clauz3ApprovalCard card={card({ profileEligible: false })} onDecide={vi.fn()} armDelayMs={0} />
  )
  expect(approve(ineligible.container)).not.toBeNull()
  expect(ineligible.container.querySelector('[data-clauz3-decision="always"]')).toBeNull()
})

it('shows who asked, as the host attested it, or that nobody was attested', () => {
  const attested = render(<Clauz3ApprovalCard card={card()} onDecide={vi.fn()} />)
  expect(attested.container.querySelector('[data-clauz3-asker]')?.textContent).toBe(
    'Asked by Dana (member) via Slack channel'
  )
  cleanup()
  const unattested = render(<Clauz3ApprovalCard card={card({ asker: null })} onDecide={vi.fn()} />)
  expect(unattested.container.querySelector('[data-clauz3-asker]')?.textContent).toBe(
    'Asker not attested'
  )
})

it('an expired card offers no decision, only dismissal', () => {
  const onDecide = vi.fn()
  const { container } = render(
    <Clauz3ApprovalCard card={card({ expired: true })} onDecide={onDecide} armDelayMs={0} />
  )
  expect(container.querySelector('[data-clauz3-expired]')?.textContent).toContain('Expired')
  expect(container.querySelector('h2')?.textContent).toBe('Approval request expired')
  expect(container.querySelector('[data-clauz3-decision]')).toBeNull()
  expect(container.querySelector('[data-clauz3-dismiss]')).not.toBeNull()
})
