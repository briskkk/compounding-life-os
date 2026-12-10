'use client'

import { Suspense } from 'react'
import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'

const STEPS = [
  { prefix: '/health', index: 1, title: '确认数据' },
  { prefix: '/reconciliation', index: 2, title: '账户对账' },
  { prefix: '/investment-plans', index: 3, title: '核对定投' },
  { prefix: '/review', index: 4, title: '完成复盘' },
] as const

function MonthCloseBannerInner() {
  const pathname = usePathname()
  const searchParams = useSearchParams()
  if (searchParams.get('from') !== 'month-close') return null

  const month = searchParams.get('month') ?? ''
  const current = STEPS.find((s) => pathname === s.prefix || pathname.startsWith(`${s.prefix}/`))
  if (!current) return null

  const monthQs = month && /^\d{4}-\d{2}$/.test(month) ? month : ''
  const backHref = monthQs ? `/month-close?month=${monthQs}` : '/month-close'
  const nextHref = current.index === 1
    ? `/reconciliation?from=month-close${monthQs ? `&month=${monthQs}` : ''}`
    : current.index === 2
      ? `/investment-plans?from=month-close${monthQs ? `&month=${monthQs}` : ''}`
      : current.index === 3
        ? `/review?period=THIS_MONTH&from=month-close${monthQs ? `&month=${monthQs}` : ''}`
        : backHref
  const nextLabel = current.index === 4
    ? '返回月结中心完成结账 →'
    : `下一步：${STEPS[current.index].title} →`

  return (
    <div
      role="region"
      aria-label="月结向导进度"
      className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-accent/35 bg-accent/10 px-4 py-2.5 text-[13px]"
    >
      <div className="flex flex-wrap items-center gap-2 text-ink">
        <span className="num rounded bg-accent px-2 py-0.5 text-[12px] font-medium text-bg">
          月结 {current.index} / 4
        </span>
        <strong>{monthQs ? `${monthQs} 月结` : '月结流程'} · {current.title}</strong>
      </div>
      <div className="flex flex-wrap items-center gap-3 text-[12px]">
        <Link href={backHref} className="text-ink-dim hover:text-ink">
          ← 返回月结中心
        </Link>
        <Link href={nextHref} className="font-medium text-accent hover:underline">
          {nextLabel}
        </Link>
      </div>
    </div>
  )
}

export function MonthCloseBanner() {
  return (
    <Suspense fallback={null}>
      <MonthCloseBannerInner />
    </Suspense>
  )
}
