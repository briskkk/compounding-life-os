'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { fmtCNY, fmtPct, toneOf } from '@/lib/format'
import { reviewPerformanceQuery, reviewQueryString } from '@/lib/review-workspace'

const METRICS = [
  { key: 'amount', label: '收益金额' },
  { key: 'pct', label: 'TWR' },
  { key: 'drawdown', label: '最大回撤' },
] as const

type Metric = typeof METRICS[number]['key']

interface ComparisonRow {
  key: string
  label: string
  amount: number | null
  pct: number | null
  drawdown: number | null
}

export function GroupReviewComparison({ rows, scope, period, month, dateRange }: {
  rows: ComparisonRow[]
  scope: string
  period: string
  month?: string
  dateRange: string
}) {
  const router = useRouter()
  const [sort, setSort] = useState<{ key: Metric; direction: 'ascending' | 'descending' }>({ key: 'amount', direction: 'descending' })
  const sorted = [...rows].sort((left, right) => {
    const a = left[sort.key]
    const b = right[sort.key]
    if (a == null && b != null) return 1
    if (a != null && b == null) return -1
    if (a != null && b != null && a !== b) return sort.direction === 'descending' ? b - a : a - b
    return left.label.localeCompare(right.label, 'zh-CN')
  })

  function changeSort(key: Metric) {
    setSort((previous) => ({
      key,
      direction: previous.key === key && previous.direction === 'descending' ? 'ascending' : 'descending',
    }))
  }

  return (
    <section className="group-review-comparison" aria-labelledby="group-comparison-heading">
      <div className="group-review-section-heading">
        <h2 id="group-comparison-heading">组合对比</h2>
        <span className="num">{dateRange}</span>
      </div>
      <div className="group-review-table-wrap">
        <table aria-labelledby="group-comparison-heading">
          <thead>
            <tr>
              <th scope="col">组合分组</th>
              {METRICS.map(({ key, label }) => (
                <th key={key} scope="col" aria-sort={sort.key === key ? sort.direction : 'none'}>
                  <button type="button" aria-label={`按${label}排序`} onClick={() => changeSort(key)}>
                    {label}{sort.key === key && <span aria-hidden="true">{sort.direction === 'descending' ? ' ↓' : ' ↑'}</span>}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sorted.map((row) => {
              const query = reviewQueryString(reviewPerformanceQuery({ scope: row.key, period, month }))
              const href = `/review/groups${query}#group-review-result`
              return (
                <tr key={row.key} data-selected={row.key === scope} onClick={(event) => {
                  if (event.target instanceof Element && event.target.closest('a')) return
                  router.push(href)
                }}>
                  <th scope="row">
                    <Link href={href} aria-current={row.key === scope ? 'page' : undefined} prefetch={false}>{row.label}</Link>
                  </th>
                  <td className={`num text-${toneOf(row.amount)}`}>{row.amount == null ? '—' : fmtCNY(row.amount, { sign: row.amount !== 0 })}</td>
                  <td className={`num text-${toneOf(row.pct)}`}>{fmtPct(row.pct, { sign: true })}</td>
                  <td className={`num text-${toneOf(row.drawdown)}`}>{fmtPct(row.drawdown)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </section>
  )
}
