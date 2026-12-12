import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type {
  Clauz3CoverageView,
  Clauz3GuaranteeView
} from '../../../../shared/clauz3/clauz3-approval-view'

function coverageClass(entry: Clauz3CoverageView): string {
  if (entry.status === 'covered') {
    return 'border-l-status-success bg-status-success-background'
  }
  if (entry.status === 'recommended_gap') {
    return 'border-l-status-warning bg-status-warning-background'
  }
  return 'border-l-destructive bg-destructive/10'
}

export function GuaranteeItem({
  guarantee
}: {
  guarantee: Clauz3GuaranteeView
}): React.JSX.Element {
  const t = useTranslate()
  const details = guarantee.symbol !== null || guarantee.documentation !== null
  return (
    <li className="space-y-0.5 rounded-md border border-border px-2.5 py-1.5">
      {guarantee.library ? (
        <p className="text-[11px] text-muted-foreground">
          {guarantee.library}
          {guarantee.mock ? (
            <span className="ml-1.5 rounded bg-status-warning-background px-1 text-status-warning-text">
              {guarantee.mock === 'mock'
                ? t('clauz3.approvals.mockBadge', '🧪 Mock')
                : t('clauz3.approvals.mixedBadge', '🧪 Mixed')}
            </span>
          ) : null}
        </p>
      ) : null}
      <code className="block font-mono text-xs break-all">{guarantee.expression}</code>
      {guarantee.description ? <p className="text-xs">{guarantee.description}</p> : null}
      {guarantee.symbol ? (
        <p className="text-[11px] text-muted-foreground">
          {t('clauz3.approvals.resolvedContract', 'Resolved contract:')}{' '}
          <code className="font-mono">{guarantee.symbol}</code>
        </p>
      ) : (
        <p className="text-[11px] text-muted-foreground">
          {t('clauz3.approvals.identityUnavailable', 'Resolved identity not recorded.')}
        </p>
      )}
      {details ? (
        <details className="text-[11px]">
          <summary className="cursor-pointer text-muted-foreground">
            {t('clauz3.approvals.sourceAndDocs', 'Source and documentation')}
          </summary>
          {guarantee.symbol ? (
            <p>
              {t('clauz3.approvals.originalExpression', 'Original expression:')}{' '}
              <code className="font-mono">{guarantee.original}</code>
            </p>
          ) : null}
          {guarantee.provenance.map((row) => (
            <p key={row.label}>
              {row.label}: <code className="font-mono break-all">{row.value}</code>
            </p>
          ))}
          {guarantee.sourceCode ? (
            <>
              <p>{t('clauz3.approvals.contractSource', 'Contract source at verification')}</p>
              <pre className="scrollbar-sleek max-h-48 overflow-auto rounded bg-muted p-2 font-mono">
                {guarantee.sourceCode}
              </pre>
            </>
          ) : null}
          {guarantee.documentation ? (
            <p className="whitespace-pre-wrap">{guarantee.documentation}</p>
          ) : null}
        </details>
      ) : null}
    </li>
  )
}

export function CoverageList({
  coverage
}: {
  coverage: Clauz3CoverageView[]
}): React.JSX.Element | null {
  if (!coverage.length) {
    return null
  }
  return (
    <ul className="space-y-1" data-clauz3-coverage="">
      {coverage.map((entry) => (
        <li
          key={entry.key}
          data-coverage-status={entry.status}
          className={cn('rounded-sm border-l-4 px-2 py-1 text-xs', coverageClass(entry))}
        >
          <strong>{entry.domain}</strong> — {entry.label}
          {entry.detail}
        </li>
      ))}
    </ul>
  )
}

/** An expired request's card: its run stopped waiting, so it offers no decision, only dismissal. */
export function Clauz3ExpiredNotice({ cardId }: { cardId: string }): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      role="status"
      data-clauz3-expired
      className="space-y-2 rounded-md border border-border bg-muted/40 px-2.5 py-2 text-xs"
    >
      <p className="font-medium">{t('clauz3.approvals.expiredTitle', 'Expired')}</p>
      <p>
        {t(
          'clauz3.approvals.expiredBody',
          'The run stopped waiting for a decision, so nothing ran. This request can no longer be approved; the agent can submit it again.'
        )}
      </p>
      <Button
        size="xs"
        variant="outline"
        data-clauz3-dismiss
        onClick={(event) => {
          if (event.isTrusted) {
            void window.api.clauz3Approvals.dismiss({ cardId })
          }
        }}
      >
        {t('clauz3.approvals.dismiss', 'Dismiss')}
      </Button>
    </div>
  )
}
