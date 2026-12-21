'use client'

import { Suspense, useEffect, useState } from 'react'
import { usePathname, useSearchParams } from 'next/navigation'
import { cx } from '@/lib/format'
import { TerminalIcon, type TerminalIconName } from '@/components/ui/terminal-icon'
import { PendingNavLink } from '@/components/layout/pending-nav-link'

export interface NavChildItem {
  href: string
  label: string
  match: (pathname: string, view: string | null) => boolean
  carryMonth?: boolean
}

export interface NavPrimaryItem {
  href: string
  label: string
  icon: TerminalIconName
  aliases: string
  matchPrefixes: string[]
  subNavLabel?: string
  children?: NavChildItem[]
}

export const NAV_GROUPS: Array<{
  label: string
  links: NavPrimaryItem[]
}> = [
  {
    label: '家庭工作台',
    links: [
      { href: '/', label: '总览', icon: 'grid', aliases: '家庭财富 家底', matchPrefixes: ['/'] },
      {
        href: '/positions',
        label: '资产',
        icon: 'layers',
        aliases: '持仓 账户 负债 配置',
        matchPrefixes: ['/positions', '/accounts', '/allocation'],
        subNavLabel: '资产视图',
        children: [
          { href: '/positions', label: '持仓明细', match: (p, v) => (p === '/positions' || (p.startsWith('/positions/') && !p.startsWith('/positions/returns'))) && v !== 'composition' },
          { href: '/positions?view=composition', label: '结构分析', match: (p, v) => p === '/positions' && v === 'composition' },
          { href: '/accounts', label: '账户与负债', match: (p, v) => (p === '/accounts' || p.startsWith('/accounts/')) && v !== 'calendar' },
          { href: '/allocation', label: '配置目标', match: (p) => p.startsWith('/allocation') },
        ],
      },
      {
        href: '/watch',
        label: '看盘',
        icon: 'activity',
        aliases: '投资 今日 行情 收益历史 收益日历 分组当日表现',
        matchPrefixes: ['/watch', '/positions/returns'],
        subNavLabel: '看盘视图',
        children: [
          { href: '/watch', label: '今日看盘', match: (p) => p === '/watch' || p.startsWith('/watch/') },
          { href: '/positions/returns', label: '收益历史', match: (p) => p.startsWith('/positions/returns') },
        ],
      },
      {
        href: '/thermometer',
        label: '市场温度',
        icon: 'thermometer',
        aliases: '温度计 恐慌指数 VXN VIX CNN 恐贪 估值 红绿灯 抄底 止盈 QDII 溢价 折溢价 纳指 标普',
        matchPrefixes: ['/thermometer'],
        subNavLabel: '市场温度视图',
        children: [
          { href: '/thermometer', label: '温度计', match: (p) => p === '/thermometer' },
          { href: '/thermometer/qdii', label: 'QDII 溢价', match: (p) => p.startsWith('/thermometer/qdii') },
        ],
      },
      {
        href: '/fund-confirmations',
        label: '记录',
        icon: 'ledger',
        aliases: '基金确认 定投 资金日历 对账 导入 流水',
        matchPrefixes: ['/fund-confirmations', '/investment-plans', '/reconciliation', '/transactions'],
        subNavLabel: '记录视图',
        children: [
          { href: '/fund-confirmations', label: '基金确认', match: (p) => p.startsWith('/fund-confirmations') },
          { href: '/investment-plans', label: '定投核对', match: (p) => p.startsWith('/investment-plans') },
          { href: '/accounts?view=calendar', label: '资金日历', match: (p, v) => p === '/accounts' && v === 'calendar' },
          { href: '/reconciliation', label: '账户对账', match: (p) => p.startsWith('/reconciliation') },
          { href: '/transactions/imports', label: '导入记录', match: (p) => p.startsWith('/transactions/imports') },
          { href: '/transactions', label: '交易流水', match: (p) => p === '/transactions' },
        ],
      },
      {
        href: '/review',
        label: '复盘',
        icon: 'review',
        aliases: '周期 月结 长期 平行宇宙 行为体检 决策',
        matchPrefixes: ['/review', '/month-close'],
        subNavLabel: '复盘视图',
        children: [
          { href: '/month-close', label: '月结中心', match: (p) => p.startsWith('/month-close'), carryMonth: true },
          { href: '/review', label: '周期复盘', match: (p) => p === '/review', carryMonth: true },
          { href: '/review/groups', label: '分组复盘', match: (p) => p.startsWith('/review/groups'), carryMonth: true },
          { href: '/review/history', label: '长期复盘', match: (p) => p.startsWith('/review/history'), carryMonth: true },
          { href: '/review/parallel', label: '平行宇宙', match: (p) => p.startsWith('/review/parallel'), carryMonth: true },
          { href: '/review/behavior', label: '行为体检', match: (p) => p.startsWith('/review/behavior'), carryMonth: true },
          { href: '/review/decisions', label: '决策库', match: (p) => p.startsWith('/review/decisions'), carryMonth: true },
        ],
      },
      {
        href: '/goals',
        label: '目标',
        icon: 'target',
        aliases: '目标测算 复利 飞轮 压力测试 FIRE 财务自由 退休',
        matchPrefixes: ['/goals'],
        subNavLabel: '目标视图',
        children: [
          { href: '/goals', label: '目标与复利飞轮', match: (p) => p === '/goals' },
          { href: '/goals/stress', label: '黑天鹅压力实验室', match: (p) => p.startsWith('/goals/stress') },
        ],
      },
    ],
  },
]

export function navMatchScore(pathname: string, link: NavPrimaryItem, viewParam: string | null = null): number {
  if (link.children?.some((child) => child.match(pathname, viewParam))) return 100
  return Math.max(...link.matchPrefixes.map((prefix) => {
    if (prefix === '/') return pathname === '/' ? 1 : -1
    return pathname === prefix || pathname.startsWith(`${prefix}/`) ? prefix.length : -1
  }))
}

function buildChildHref(child: NavChildItem, monthParam: string | null): string {
  if (!child.carryMonth || !monthParam || !/^\d{4}-\d{2}$/.test(monthParam)) return child.href
  const sep = child.href.includes('?') ? '&' : '?'
  return `${child.href}${sep}month=${encodeURIComponent(monthParam)}`
}

function NavInner({ mobile = false, hidden = false }: { mobile?: boolean; hidden?: boolean }) {
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const viewParam = searchParams.get('view')
  const monthParam = searchParams.get('month')

  const activeHref = NAV_GROUPS
    .flatMap((group) => group.links)
    .map((link) => ({ href: link.href, score: navMatchScore(pathname, link, viewParam) }))
    .filter((item) => item.score >= 0)
    .sort((a, b) => b.score - a.score)[0]?.href

  // 手风琴展开状态：默认仅展开当前所在的一级模块，点击箭头可跨模块快速展开
  const [expandedHref, setExpandedHref] = useState<string | null>(activeHref ?? null)

  useEffect(() => {
    setExpandedHref(activeHref ?? null)
  }, [activeHref])

  return (
    <nav hidden={hidden} className={mobile ? 'mobile-primary-nav' : 'terminal-nav'} aria-label={mobile ? '手机常用导航' : '主导航'}>
      {NAV_GROUPS.map((group) => (
        <section key={group.label} className="terminal-nav-group" aria-label={group.label}>
          {!mobile && <p>{group.label}</p>}
          {group.links.filter((link) => !mobile || ['/', '/positions', '/watch', '/review'].includes(link.href)).map((link) => {
            const active = link.href === activeHref
            const hasChildren = !mobile && Boolean(link.children?.length)
            const isExpanded = hasChildren && expandedHref === link.href
            return (
              <div key={link.href} className="terminal-nav-branch">
                <div className="terminal-nav-row">
                  <PendingNavLink
                    href={link.href}
                    title={link.label}
                    aria-label={link.label}
                    aria-current={active ? 'page' : undefined}
                    className={cx('terminal-nav-item', active && 'is-active')}
                  >
                    <TerminalIcon name={link.icon} />
                    <span className="terminal-nav-label">{link.label}</span>
                  </PendingNavLink>
                  {hasChildren && (
                    <button
                      type="button"
                      className={cx('terminal-nav-toggle', isExpanded && 'is-open')}
                      aria-label={isExpanded ? `收起${link.label}二级菜单` : `展开${link.label}二级菜单`}
                      aria-expanded={isExpanded}
                      onClick={() => setExpandedHref((cur) => (cur === link.href ? null : link.href))}
                    >
                      <TerminalIcon name="chevron" />
                    </button>
                  )}
                </div>
                {isExpanded && link.children && (
                  <nav className="terminal-subnav" aria-label={link.subNavLabel ?? `${link.label}子菜单`}>
                    {link.children.map((child) => {
                      const childActive = child.match(pathname, viewParam)
                      return (
                        <PendingNavLink
                          key={child.href}
                          href={buildChildHref(child, monthParam)}
                          aria-label={child.label}
                          aria-current={childActive ? 'page' : undefined}
                          className={cx('terminal-subnav-item', childActive && 'is-active')}
                        >
                          {child.label}
                        </PendingNavLink>
                      )
                    })}
                  </nav>
                )}
              </div>
            )
          })}
        </section>
      ))}
    </nav>
  )
}

export function Nav({ mobile = false, hidden = false }: { mobile?: boolean; hidden?: boolean }) {
  return (
    <Suspense fallback={null}>
      <NavInner mobile={mobile} hidden={hidden} />
    </Suspense>
  )
}
