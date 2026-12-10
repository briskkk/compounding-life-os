import { getSession } from '@/lib/session'
import { loadBenchmarkSeries, loadEngineState, loadHouseholdWealthSeries } from '@/lib/queries'
import { PageHeader, SetupScreen } from '@/components/ui/ui'
import { ReviewDomainNav } from '@/components/layout/review-domain-nav'
import { simulateParallelUniverse } from '@/lib/engine/parallel-universe'
import { ParallelUniverseClient, type ParallelBenchmarkOption } from '@/components/review/parallel-universe-client'

export const dynamic = 'force-dynamic'

const PARALLEL_BENCHMARKS = [
  { symbol: 'sh000300', label: '沪深300' },
  { symbol: 'sz399006', label: '创业板指' },
  { symbol: 'sh000688', label: '科创50' },
  { symbol: '^GSPC', label: '标普500' },
  { symbol: '^NDX', label: '纳斯达克100' },
] as const

export default async function ParallelUniversePage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; period?: string; date?: string; step?: string; scope?: string }>
}) {
  const sp = await searchParams
  const ctx = await getSession()
  if (!ctx) return <SetupScreen />

  const state = await loadEngineState(ctx)
  const series = await loadHouseholdWealthSeries(ctx, state)
  const from = series.length > 0 ? new Date(`${series[0].date}T00:00:00Z`) : new Date(Date.now() - 365 * 86_400_000)
  const to = new Date()
  const benchmarks = await Promise.all(
    PARALLEL_BENCHMARKS.map(async (item) => ({
      ...item,
      points: await loadBenchmarkSeries(item.symbol, from, to),
    })),
  )

  const portfolioPoints = series.map((p) => ({
    date: p.date,
    investable: p.investable,
    contributions: p.contributions,
  }))

  const options: ParallelBenchmarkOption[] = benchmarks.flatMap((b) => {
    const result = simulateParallelUniverse(
      portfolioPoints,
      b.points.map((pt) => ({ date: pt.date, close: pt.close })),
    )
    return result ? [{ symbol: b.symbol, label: b.label, result }] : []
  })

  return (
    <div className="page-shell">
      <PageHeader
        title="平行宇宙回测"
        description="用真实外部出入金对照同日定投主流指数，量化真实超额收益。"
      />
      <ReviewDomainNav active="parallel" params={sp} />
      <ParallelUniverseClient options={options} />
    </div>
  )
}
