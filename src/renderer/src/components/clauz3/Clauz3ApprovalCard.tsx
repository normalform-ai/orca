import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Copy, ShieldCheck } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { SecuritySurface } from '@/components/ui/security-surface'
import { NativeChatHighlightedCode } from '@/components/native-chat/markdown/code/NativeChatHighlightedCode'
import type {
  Clauz3ApprovalCardView,
  Clauz3DecideArgs,
  Clauz3DecideResult,
  Clauz3PanelDecision
} from '../../../../shared/clauz3/clauz3-approval-view'
import { Clauz3ExpiredNotice, CoverageList, GuaranteeItem } from './Clauz3ApprovalCardSections'

/** Approve keys and buttons stay inert this long after a card appears or changes. */
export const CLAUZ3_APPROVE_ARM_DELAY_MS = 750

const IS_MAC = typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')
const MOD = IS_MAC ? '⌘' : 'Ctrl+'

type Decide = (args: Omit<Clauz3DecideArgs, 'cardId'>) => Promise<Clauz3DecideResult>

/**
 * One clauz3 approval request, field for field as clauz3's web card. It only displays what main
 * sent and names the card id when deciding; it never sees a token, an origin or a request id it
 * could aim elsewhere. Approving is withheld while anything could not be shown in full.
 */
export function Clauz3ApprovalCard({
  card,
  onDecide,
  autoFocus = false,
  armDelayMs = CLAUZ3_APPROVE_ARM_DELAY_MS
}: {
  card: Clauz3ApprovalCardView
  onDecide: Decide
  autoFocus?: boolean
  armDelayMs?: number
}): React.JSX.Element {
  const t = useTranslate()
  const root = useRef<HTMLElement | null>(null)
  const [armedCardId, setArmedCardId] = useState<string | null>(
    armDelayMs <= 0 ? card.cardId : null
  )
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [confirmingRemember, setConfirmingRemember] = useState(false)
  const armed = armedCardId === card.cardId
  const approvable = card.approveBlockers.length === 0
  const gaps = card.coverage.filter((entry) => entry.gap)
  const severeGap = gaps.some((entry) => entry.status !== 'recommended_gap')

  useEffect(() => {
    setConfirmingRemember(false)
    if (armDelayMs <= 0) {
      setArmedCardId(card.cardId)
      return
    }
    const timer = setTimeout(() => setArmedCardId(card.cardId), armDelayMs)
    return () => clearTimeout(timer)
  }, [card.cardId, armDelayMs])

  useEffect(() => {
    if (autoFocus) {
      root.current?.focus()
    }
  }, [autoFocus, card.cardId])

  const decide = async (decision: Clauz3PanelDecision, remember = false): Promise<void> => {
    if (busy || card.expired || (decision === 'approved_once' && (!armed || !approvable))) {
      return
    }
    setBusy(true)
    setResult(t('clauz3.approvals.saving', 'Saving decision…'))
    const outcome = await onDecide({
      decision,
      ...(remember ? { remember } : {}),
      ...(note.trim() ? { feedback: note.trim() } : {})
    })
    setBusy(false)
    setResult(outcome.ok ? t('clauz3.approvals.saved', 'Decision saved.') : outcome.message)
  }

  // Only a real person's input counts: script-dispatched events are not trusted.
  const onClick =
    (decision: Clauz3PanelDecision, remember = false) =>
    (event: React.MouseEvent): void => {
      if (event.isTrusted) {
        void decide(decision, remember)
      }
    }

  const onKeyDown = (event: React.KeyboardEvent): void => {
    event.stopPropagation()
    if (!event.isTrusted) {
      return
    }
    const mod = IS_MAC ? event.metaKey : event.ctrlKey
    if (mod && event.key === 'Enter' && event.shiftKey) {
      event.preventDefault()
      if (card.profileEligible && approvable && armed) {
        setConfirmingRemember(true)
      }
    } else if (mod && event.key === 'Enter') {
      event.preventDefault()
      void (confirmingRemember ? decide('approved_once', true) : decide('approved_once'))
    } else if (mod && event.key === 'Backspace') {
      event.preventDefault()
      void decide('rejected')
    } else if (event.key === 'Escape' && confirmingRemember) {
      event.preventDefault()
      setConfirmingRemember(false)
    }
  }

  const copyHash = (): void => {
    void navigator.clipboard?.writeText(card.programSha256)
  }

  return (
    <SecuritySurface>
      <section
        ref={root}
        tabIndex={-1}
        role="region"
        aria-label={t('clauz3.approvals.regionLabel', 'clauz3 approval request')}
        data-clauz3-card={card.cardId}
        onKeyDown={onKeyDown}
        className="flex min-h-0 flex-col gap-3 rounded-lg border border-border bg-popover p-3 text-sm text-popover-foreground shadow-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <header className="space-y-1">
          <div className="flex items-center gap-2">
            <ShieldCheck className="size-4 shrink-0 text-status-warning" aria-hidden="true" />
            <h2 className="text-sm font-semibold">
              {card.expired
                ? t('clauz3.approvals.expiredHeading', 'Approval request expired')
                : t('clauz3.approvals.waiting', '{{agent}} is waiting for your approval', {
                    agent: card.session.agent
                  })}
            </h2>
          </div>
          <p className="text-xs text-muted-foreground" data-clauz3-asker>
            {card.asker
              ? t('clauz3.approvals.askedBy', 'Asked by {{asker}}', {
                  asker: card.asker
                })
              : t('clauz3.approvals.askerNotAttested', 'Asker not attested')}
          </p>
          <p className="text-xs text-muted-foreground">
            {t('clauz3.approvals.target', 'Target')}: <strong>{card.target}</strong> ·{' '}
            <code className="font-mono">{card.requestId}</code>
          </p>
          <p className="flex items-center gap-1 text-xs text-muted-foreground">
            {t('clauz3.approvals.programHash', 'program_sha256')}{' '}
            <code className="font-mono" title={card.programSha256}>
              {card.programSha256.slice(0, 12)}
            </code>
            <Button
              variant="ghost"
              size="chip"
              aria-label={t('clauz3.approvals.copyHash', 'Copy program_sha256')}
              onClick={copyHash}
            >
              <Copy aria-hidden="true" />
            </Button>
          </p>
        </header>

        <section className="space-y-1.5">
          <h3 className="text-xs font-semibold">
            {t('clauz3.approvals.verifiedLimits', 'Verified limits')}
          </h3>
          <ul className="space-y-1.5">
            {card.guarantees.length ? (
              card.guarantees.map((guarantee) => (
                <GuaranteeItem key={guarantee.key} guarantee={guarantee} />
              ))
            ) : (
              <li className="text-xs text-muted-foreground">
                {t('clauz3.approvals.noneDeclared', 'None declared.')}
              </li>
            )}
          </ul>
        </section>

        {card.mockDeclarations ? (
          <details className="rounded-md border border-status-warning-border bg-status-warning-background px-2.5 py-1.5 text-xs">
            <summary className="cursor-pointer font-medium">
              {card.mockDeclarations.declared.length
                ? t('clauz3.approvals.simulatedTools', 'Includes simulated tools')
                : t('clauz3.approvals.sourceInspection', 'Source inspection details')}
            </summary>
            {card.mockDeclarations.declared.length ? (
              <>
                <p>
                  {t(
                    'clauz3.approvals.simulatedNote',
                    'The library author marks these tools as simulations. This is not enforced isolation; review the implementation for details.'
                  )}
                </p>
                <ul className="list-disc pl-4">
                  {card.mockDeclarations.declared.map((name) => (
                    <li key={name}>
                      <code className="font-mono">{name}</code>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
            {card.mockDeclarations.errors.length ? (
              <>
                <p>{t('clauz3.approvals.inspectionErrors', 'Could not inspect all sources:')}</p>
                <ul className="list-disc pl-4">
                  {card.mockDeclarations.errors.map((error) => (
                    <li key={error}>{error}</li>
                  ))}
                </ul>
              </>
            ) : null}
          </details>
        ) : null}

        <CoverageList coverage={card.coverage} />
        {!card.coverage.length ? (
          <p className="text-xs text-muted-foreground">
            {t('clauz3.approvals.noPolicies', 'No domain policies applied.')}
          </p>
        ) : null}

        <section className="flex min-h-0 flex-col gap-1">
          <h3 className="text-xs font-semibold">
            {t('clauz3.approvals.program', 'Program')}{' '}
            <span className="font-normal text-muted-foreground">
              {t('clauz3.approvals.lineCount', '{{count}} lines', { count: card.programLineCount })}
            </span>
          </h3>
          <pre
            data-clauz3-program=""
            className="scrollbar-sleek max-h-[40vh] min-h-16 overflow-auto rounded-md border border-border bg-muted/50 p-2 font-mono text-xs leading-5"
          >
            <code>
              <NativeChatHighlightedCode code={card.program} language="python" />
            </code>
          </pre>
        </section>

        {card.proofs.length ? (
          <details className="text-xs">
            <summary className="cursor-pointer text-muted-foreground">
              {t('clauz3.approvals.proofResults', 'Proof results')}
            </summary>
            <ul className="list-disc pl-4">
              {card.proofs.map((proof) => (
                <li key={proof.key}>{proof.text}</li>
              ))}
            </ul>
          </details>
        ) : null}

        {card.approvalsPaused ? (
          <p className="text-xs">
            {t(
              'clauz3.approvals.paused',
              'An automatic approval rule matches, but automatic approvals are paused in this conversation because libraries were added after it started.'
            )}
          </p>
        ) : null}
        {card.profileError ? (
          <p className="text-xs text-status-warning-text" data-clauz3-profile-error="">
            {card.profileError}
          </p>
        ) : null}

        {gaps.length ? (
          <p
            role="note"
            className={cn(
              'flex items-start gap-1.5 rounded-md border px-2.5 py-1.5 text-xs',
              severeGap
                ? 'border-destructive/40 bg-destructive/10'
                : 'border-status-warning-border bg-status-warning-background'
            )}
          >
            <AlertTriangle
              className={cn(
                'mt-0.5 size-3.5 shrink-0',
                severeGap ? 'text-destructive' : 'text-status-warning'
              )}
              aria-hidden="true"
            />
            {t(
              'clauz3.approvals.gapWarning',
              '{{count}} effect(s) are not fully covered by proved guarantees: {{domains}}.',
              {
                count: gaps.length,
                domains: gaps.map((gap) => `${gap.domain} (${gap.label})`).join(', ')
              }
            )}
          </p>
        ) : null}

        {approvable ? null : (
          <div
            role="alert"
            className="rounded-md border border-destructive bg-destructive/10 px-2.5 py-1.5 text-xs"
          >
            <p className="font-medium">
              {t('clauz3.approvals.cannotApprove', 'Orca cannot offer approval for this request:')}
            </p>
            <ul className="list-disc pl-4">
              {card.approveBlockers.map((blocker) => (
                <li key={blocker}>{blocker}</li>
              ))}
            </ul>
          </div>
        )}

        {card.expired ? (
          <Clauz3ExpiredNotice cardId={card.cardId} />
        ) : (
          <>
            <label className="flex flex-col gap-1 text-xs font-medium">
              {t('clauz3.approvals.note', 'Optional reason or note')}
              <Textarea
                value={note}
                onChange={(event) => setNote(event.target.value)}
                className="min-h-12"
                spellCheck
              />
            </label>

            {confirmingRemember ? (
              <div className="space-y-2 rounded-md border border-border bg-muted/40 px-2.5 py-2 text-xs">
                <p>
                  {t(
                    'clauz3.approvals.rememberScope',
                    'Always allow remembers this exact contract for this project and its trusted code. A future program is approved automatically only when it proves the same guarantees.'
                  )}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="xs"
                    disabled={busy || !armed}
                    onClick={onClick('approved_once', true)}
                  >
                    {t('clauz3.approvals.confirmAlways', 'Approve and always allow')} ({MOD}↩)
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => setConfirmingRemember(false)}>
                    {t('clauz3.approvals.cancel', 'Cancel')}
                  </Button>
                </div>
              </div>
            ) : null}

            <div className="flex flex-wrap gap-2">
              {approvable ? (
                <Button
                  size="sm"
                  disabled={busy || !armed}
                  onClick={onClick('approved_once')}
                  data-clauz3-decision="approved_once"
                >
                  {t('clauz3.approvals.approveOnce', 'Approve once')} ({MOD}↩)
                </Button>
              ) : null}
              {approvable && card.profileEligible && !confirmingRemember ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || !armed}
                  onClick={(event) => event.isTrusted && setConfirmingRemember(true)}
                  data-clauz3-decision="always"
                >
                  {t('clauz3.approvals.alwaysAllow', 'Always allow…')}
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="destructive"
                disabled={busy}
                onClick={onClick('rejected')}
                data-clauz3-decision="rejected"
              >
                {t('clauz3.approvals.reject', 'Reject')} (
                {IS_MAC ? '⌘⌫' : t('clauz3.approvals.rejectKeyOther', 'Ctrl+Backspace')})
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={onClick('rejected_contract')}
              >
                {t('clauz3.approvals.rejectContract', 'Reject contract')}
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={onClick('request_more')}>
                {t('clauz3.approvals.needMoreInfo', 'Need more info')}
              </Button>
            </div>
          </>
        )}
        <p role="status" className="min-h-4 text-xs text-muted-foreground">
          {result}
        </p>
      </section>
    </SecuritySurface>
  )
}
