import { PendingNavLink } from '@/components/layout/pending-nav-link'
import { cx } from '@/lib/format'

export type RecordDomainView = 'confirmations' | 'plans' | 'calendar' | 'reconciliation' | 'imports' | 'transactions'

const RECORD_DOMAIN_VIEWS: Array<{ key: RecordDomainView; href: string; label: string }> = [
  { key: 'confirmations', href: '/fund-confirmations', label: '基金确认' },
  { key: 'plans', href: '/investment-plans', label: '定投核对' },
  { key: 'calendar', href: '/accounts?view=calendar', label: '资金日历' },
  { key: 'reconciliation', href: '/reconciliation', label: '账户对账' },
  { key: 'imports', href: '/transactions/imports', label: '导入记录' },
  { key: 'transactions', href: '/transactions', label: '交易流水' },
]

export function RecordDomainNav({ active }: { active: RecordDomainView }) {
  return (
    <nav className="workflow-domain-nav" aria-label="记录视图">
      {RECORD_DOMAIN_VIEWS.map((view) => (
        <PendingNavLink
          key={view.key}
          href={view.href}
          aria-label={view.label}
          aria-current={view.key === active ? 'page' : undefined}
          className={cx(view.key === active && 'is-active')}
        >
          <strong>{view.label}</strong>
        </PendingNavLink>
      ))}
    </nav>
  )
}
