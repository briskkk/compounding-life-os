import Link from 'next/link'
import { redirect } from 'next/navigation'
import { getSession } from '@/lib/session'
import { getGroupPerformance } from '@/lib/group-performance'
import { performanceBetween, performancePresetOf, performancePresetRange, type PerformancePreset } from '@/lib/engine/period-performance'
import { reviewRange } from '@/lib/engine/review'
import { dateKeyAt } from '@/lib/engine/watch-market'
import { riskMetrics } from '@/lib/engine/risk'
import { PageHeader, SetupScreen } from '@/components/ui'
import { ReviewDomainNav } from '@/components/review-domain-nav'
import { GroupReviewComparison } from '@/components/group-review-comparison'
import { GroupReviewMonthControl } from '@/components/group-review-month-control'
import { cx, fmtCNY, fmtPct, toneOf } from '@/lib/format'
import { reviewMonthOf, reviewPerformanceQuery, reviewQueryString } from '@/lib/review-workspace'
import './group-review.css'

export const dynamic = 'force-dynamic'

const PERIODS: { key: PerformancePreset; label: string }[] = [
  { key: 'THIS_WEEK', label: '本周' },
  { key: 'THIS_MONTH', label: '按月' },
  { key: 'THIS_YEAR', label: '今年' },
  { key: 'LAST_7_DAYS', label: '近 7 日' },
  { key: 'LAST_30_DAYS', label: '近 30 日' },
  { key: 'LAST_YEAR', label: '近一年' },
  { key: 'ALL', label: '全部' },
]

export default async function GroupReviewPage({ searchParams }: { searchParams: Promise<{ scope?: string; period?: string; month?: string }> }) {
  const params = await searchParams
  const ctx = await getSession()
  if (!ctx) return <SetupScreen />
  const data = await getGroupPerformance(ctx, params.scope, true)
  if (!data) redirect('/login')
  const period = performancePresetOf(params.period) ?? 'THIS_MONTH'
  const now = new Date()
  const currentMonth = dateKeyAt(now).slice(0, 7)
  const reportingNow = data.activeTradingDay ? new Date(`${data.activeTradingDay}T12:00:00+08:00`) : now
  const requestedMonth = reviewMonthOf(params.month)
  const earliestDate = data.groups.flatMap(({ series }) => series[0] ? [series[0].date] : []).sort()[0]
  const range = period === 'THIS_MONTH' && requestedMonth && requestedMonth <= currentMonth
    && requestedMonth !== dateKeyAt(reportingNow).slice(0, 7)
    ? reviewRange('THIS_MONTH', now, requestedMonth)
    : performancePresetRange(period, reportingNow, earliestDate)
  const month = period === 'THIS_MONTH' ? range.startDate.slice(0, 7) : undefined
  const summaries = data.groups.map(({ key, label, series }) => {
    const result = performanceBetween(series, range.startDate, range.endDate, range.label)
    const risk = riskMetrics(result.curve)
    const validDays = result.curve.filter((point) => point.dailyPct != null).length
    return { key, label, result, risk, validDays, drawdown: validDays > 0 ? risk.maxDrawdown : null }
  })
  const selected = summaries.find(({ key }) => key === data.scope.key)
  const rows = data.assets.map((asset) => ({
    ...asset,
    result: performanceBetween(asset.series, range.startDate, range.endDate, range.label),
  })).filter((asset) => asset.result.endDate != null).sort((a, b) => Math.abs(b.result.amount ?? 0) - Math.abs(a.result.amount ?? 0))
  const result = selected?.result
  const coverage = result?.curve.at(-1)?.valuationCoverage
  const historyHref = `/review/returns${reviewQueryString(reviewPerformanceQuery({ scope: data.scope.key, period, month }))}`

  return (
    <div className="page-shell review-shell group-review-page">
      <PageHeader title="分组复盘" right={<Link href="/positions?view=composition#manage-groups" className="text-accent">管理分组 →</Link>} />
      <ReviewDomainNav active="group-review" params={{ scope: data.scope.key, period, month }} />
      {!selected || !result ? (
        <section className="group-review-empty">
          <h2>暂无可复盘的组合</h2>
          <p>录入持仓后，可在这里按组合复盘。</p>
          <Link href="/transactions#new-entry">录入流水 →</Link>
        </section>
      ) : <>
        <div className="group-review-period-row">
          <span>查看周期</span>
          <div role="group" aria-label="分组复盘周期">
            {PERIODS.map((item) => (
              <Link key={item.key} href={`/review/groups${reviewQueryString(reviewPerformanceQuery({ scope: data.scope.key, period: item.key, month }))}`} aria-current={period === item.key ? 'page' : undefined} className="group-review-period" prefetch={false}>{item.label}</Link>
            ))}
          </div>
          {month && <GroupReviewMonthControl scope={data.scope.key} month={month} currentMonth={currentMonth} />}
        </div>

        <GroupReviewComparison
          rows={summaries.map(({ key, label, result, drawdown }) => ({ key, label, amount: result.amount, pct: result.pct, drawdown }))}
          scope={data.scope.key}
          period={period}
          month={month}
          dateRange={`${range.startDate} — ${range.endDate}`}
        />
        <section id="group-review-result" className="group-review-result" aria-label="分组复盘结果">
          <div className="group-review-result-top">
            <div>
              <h2>{selected.label} · {range.label}</h2>
              <p>{range.startDate} — {range.endDate} · {data.assets.length} 项当前持仓</p>
            </div>
            <Link href={historyHref} className="group-review-history-link">查看收益曲线与日历 ↗</Link>
          </div>
          <div className="group-review-headline">
            <div><span>区间投资收益</span><strong className={`num text-${toneOf(result.amount)}`}>{result.amount == null ? '证据不足' : fmtCNY(result.amount, { sign: result.amount !== 0 })}</strong></div>
            <div><span>时间加权收益</span><strong className={`num text-${toneOf(result.pct)}`}>{result.pct == null ? '证据不足' : fmtPct(result.pct, { sign: true })}</strong></div>
          </div>
          <div className="group-review-bridge" aria-label="区间收益对账">
            <div><span>期初资产</span><strong className="num">{result.baseNetWorth == null ? '—' : fmtCNY(result.baseNetWorth)}</strong></div>
            <span aria-hidden="true">＋</span>
            <div><span>期间净投入</span><strong className="num">{result.netFlow == null ? '—' : fmtCNY(result.netFlow, { sign: true })}</strong></div>
            <span aria-hidden="true">＋</span>
            <div><span>投资收益</span><strong className="num">{result.amount == null ? '—' : fmtCNY(result.amount, { sign: true })}</strong></div>
            <span aria-hidden="true">＝</span>
            <div><span>期末资产</span><strong className="num">{result.endNetWorth == null ? '—' : fmtCNY(result.endNetWorth)}</strong></div>
          </div>
          <p className="group-review-result-note">历史收益按当前分组和持仓成员重算。</p>
        </section>

        <div className="group-review-detail-grid">
          <section className="group-review-contributions">
            <div className="group-review-section-heading"><h2>资产贡献</h2><span>按收益绝对额排序</span></div>
            <div className="group-review-table-wrap">
              <table>
                <thead><tr><th>资产</th><th>期末市值</th><th>净投入</th><th>投资收益</th><th>TWR</th></tr></thead>
                <tbody>{rows.map((asset) => (
                  <tr key={asset.id}>
                    <td><Link href={`/positions/${asset.id}`}>{asset.name}</Link><small className="num">{asset.symbol}</small></td>
                    <td className="num">{asset.result.endNetWorth == null ? '—' : fmtCNY(asset.result.endNetWorth)}</td>
                    <td className="num">{asset.result.netFlow == null ? '—' : fmtCNY(asset.result.netFlow, { sign: true })}</td>
                    <td className={cx('num', asset.result.amount != null && (asset.result.amount >= 0 ? 'text-up' : 'text-down'))}>{asset.result.amount == null ? '—' : fmtCNY(asset.result.amount, { sign: true })}</td>
                    <td className="num">{asset.result.pct == null ? '—' : fmtPct(asset.result.pct, { sign: true })}</td>
                  </tr>
                ))}</tbody>
              </table>
              {rows.length === 0 && <p className="group-review-no-rows">所选周期内没有可复盘的资产收益。</p>}
            </div>
          </section>
          <aside className="group-review-evidence">
            <h2>风险与数据质量</h2>
            <dl>
              <div><dt>最大回撤</dt><dd className="num">{fmtPct(selected.drawdown)}</dd></div>
              <div><dt>年化波动</dt><dd className="num">{selected.risk.volatility == null ? '样本不足' : fmtPct(selected.risk.volatility)}</dd></div>
              <div><dt>有效收益日</dt><dd className="num">{selected.validDays} 天</dd></div>
              <div><dt>期末行情覆盖</dt><dd className="num">{coverage == null ? '—' : fmtPct(coverage)}</dd></div>
            </dl>
          </aside>
        </div>
      </>}
    </div>
  )
}
