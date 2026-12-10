import { redirect } from 'next/navigation'
import { PortfolioHistory } from '@/components/watch/portfolio-history'
import Link from 'next/link'
import { WatchDomainNav } from '@/components/layout/watch-domain-nav'
import './history.css'
import { prisma } from '@/lib/db'
import { getSession } from '@/lib/session'
import { DEFAULT_HISTORY_RANGE, historyPresetOf, parsePreferences } from '@/lib/preferences'
import { loadBenchmarks } from '@/lib/queries'
import { getGroupPerformance } from '@/lib/group-performance'
import { dateKeyAt } from '@/lib/engine/watch-market'
import { isReturnObservation } from '@/lib/engine/valuation-status'
import { reviewMonthOf, reviewPerformanceQuery, reviewQueryString, strategyScopeName } from '@/lib/review-workspace'
import { PerformanceScopePicker } from '@/components/review/performance-scope-picker'

export const dynamic = 'force-dynamic'

export default async function AssetReturnsPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; scope?: string; period?: string }>
}) {
  const params = await searchParams
  const session = await getSession()
  if (!session) redirect('/login')

  const preferencesPromise = session.userId
    ? prisma.user.findUnique({ where: { id: session.userId }, select: { preferences: true } })
    : Promise.resolve(null)
  const [data, preferences] = await Promise.all([getGroupPerformance(session, params.scope), preferencesPromise])
  if (!data) redirect('/login')
  const scopeLabel = strategyScopeName(data.scope.key)
  const scoped = scopeLabel ? data : null
  const now = new Date()
  const requestedPeriod = historyPresetOf(params.period)
  const requestedMonth = reviewMonthOf(params.month)
  const initialMonth = requestedMonth && requestedMonth <= dateKeyAt(now).slice(0, 7)
    && (!requestedPeriod || requestedPeriod === 'THIS_MONTH') ? requestedMonth : undefined
  const defaultRange = historyPresetOf(parsePreferences(preferences?.preferences ?? null).defaultRange)
  const { activeTradingDay } = data
  const hasEarlierObservationThisYear = activeTradingDay != null && data.series.some((point) =>
    point.date.slice(0, 4) === activeTradingDay.slice(0, 4)
      && point.date < activeTradingDay && isReturnObservation(point.valuationStatus),
  )
  const fallbackRange = hasEarlierObservationThisYear ? DEFAULT_HISTORY_RANGE : 'ALL'
  const initialPreset = initialMonth ? 'THIS_MONTH' : requestedPeriod ?? defaultRange ?? fallbackRange

  const series = data.series

  // 基准向前多取 10 天，保证区间首日落在非交易日时仍有可用收盘价。
  const benchmarks = series.length > 0
    ? await loadBenchmarks(
      new Date(new Date(`${series[0].date}T00:00:00Z`).getTime() - 10 * 86400000),
      now,
    )
    : []

  return (
    <div className="page-shell asset-returns-page">
      <header className="asset-returns-header">
        <h1 className="page-title">收益历史</h1>
      </header>
      <WatchDomainNav active="returns" />
      <div className="asset-returns-scope">
        <PerformanceScopePicker options={data.scopes} value={data.scope.key} />
        {scopeLabel && <Link href={`/review/groups${reviewQueryString(reviewPerformanceQuery({
          scope: data.scope.key, period: initialPreset, month: initialMonth,
        }))}`} className="text-accent">查看分组复盘 →</Link>}
      </div>
      <PortfolioHistory
        key={`${initialPreset}:${initialMonth ?? 'current'}`}
        series={series}
        activeTradingDay={data.activeTradingDay}
        benchmarks={benchmarks}
        initialPreset={initialPreset}
        initialMonth={initialMonth}
        scopeLabel={scopeLabel}
        assetIds={scoped?.assets.map(({ id }) => id)}
      />
    </div>
  )
}
