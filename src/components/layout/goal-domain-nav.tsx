import { PendingNavLink } from '@/components/layout/pending-nav-link'
import { cx } from '@/lib/format'

export type GoalDomainView = 'goals' | 'stress'

const VIEWS: Array<{ key: GoalDomainView; href: string; label: string }> = [
  { key: 'goals', href: '/goals', label: '目标与复利飞轮' },
  { key: 'stress', href: '/goals/stress', label: '黑天鹅压力实验室' },
]

export function GoalDomainNav({ active }: { active: GoalDomainView }) {
  return (
    <nav className="workflow-domain-nav" aria-label="目标视图">
      {VIEWS.map((view) => (
        <PendingNavLink
          key={view.key}
          href={view.href}
          aria-current={view.key === active ? 'page' : undefined}
          className={cx(view.key === active && 'is-active')}
        >
          <strong>{view.label}</strong>
        </PendingNavLink>
      ))}
    </nav>
  )
}
