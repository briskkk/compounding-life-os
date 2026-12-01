import { PendingNavLink } from '@/components/pending-nav-link'
import { cx } from '@/lib/format'

export type AssetDomainView = 'holdings' | 'composition' | 'accounts' | 'allocation' | 'returns' | 'calendar'

const ASSET_DOMAIN_VIEWS: Array<{ key: AssetDomainView; href: string; label: string }> = [
  { key: 'holdings', href: '/positions', label: '持仓明细' },
  { key: 'composition', href: '/positions?view=composition', label: '结构分析' },
  { key: 'accounts', href: '/accounts', label: '账户与负债' },
  { key: 'returns', href: '/positions/returns', label: '收益历史' },
  { key: 'calendar', href: '/accounts?view=calendar', label: '资金日历' },
  { key: 'allocation', href: '/allocation', label: '配置目标' },
]

export function AssetDomainNav({ active }: { active: AssetDomainView }) {
  return (
    <nav className="workflow-domain-nav asset-domain-nav" aria-label="资产视图">
      {ASSET_DOMAIN_VIEWS.map((view) => (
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
