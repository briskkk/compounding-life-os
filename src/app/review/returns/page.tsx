import { redirect } from 'next/navigation'
import { PortfolioHistory } from '@/components/portfolio-history'
import { ReviewDomainNav } from '@/components/review-domain-nav'
import { prisma } from '@/lib/db'
import { getSession } from '@/lib/session'
import { parsePreferences } from '@/lib/preferences'
import { loadBenchmarks } from '@/lib/queries'
import { getGroupPerformance } from '@/lib/group-performance'
import { dateKeyAt } from '@/lib/engine/watch-market'
import { performancePresetOf } from '@/lib/engine/period-performance'
import { reviewMonthOf, strategyScopeName } from '@/lib/review-workspace'
import { PerformanceScopePicker } from '@/components/performance-scope-picker'

export const dynamic = 'force-dynamic'

export default async function ReviewReturnsPage({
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
  const requestedPeriod = performancePresetOf(params.period)
  const requestedMonth = reviewMonthOf(params.month)
  const initialMonth = requestedMonth && requestedMonth <= dateKeyAt(now).slice(0, 7)
    && (!requestedPeriod || requestedPeriod === 'THIS_MONTH') ? requestedMonth : undefined
  const defaultRange = parsePreferences(preferences?.preferences ?? null).defaultRange ?? undefined
  const initialPreset = initialMonth ? 'THIS_MONTH' : requestedPeriod ?? defaultRange

  const series = data.series

  // 基准向前多取 10 天，保证区间首日落在非交易日时仍有可用收盘价。
  const benchmarks = series.length > 0
    ? await loadBenchmarks(
      new Date(new Date(`${series[0].date}T00:00:00Z`).getTime() - 10 * 86400000),
      now,
    )
    : []

  return (
    <div className="page-shell review-shell">
      <ReviewDomainNav active="returns" params={{ scope: data.scope.key, period: requestedPeriod, month: initialMonth }} />
      <PerformanceScopePicker options={data.scopes} value={data.scope.key} />
      <PortfolioHistory
        key={`${initialPreset ?? 'default'}:${initialMonth ?? 'current'}`}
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
