import { PendingNavLink } from '@/components/layout/pending-nav-link'
import { cx } from '@/lib/format'

export type WatchDomainView = 'watch' | 'returns'

const WATCH_DOMAIN_VIEWS: Array<{ key: WatchDomainView; href: string; label: string }> = [
  { key: 'watch', href: '/watch', label: '今日看盘' },
  { key: 'returns', href: '/positions/returns', label: '收益历史' },
]

export function WatchDomainNav({ active }: { active: WatchDomainView }) {
  return (
    <nav className="workflow-domain-nav" aria-label="看盘视图">
      {WATCH_DOMAIN_VIEWS.map((view) => (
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
