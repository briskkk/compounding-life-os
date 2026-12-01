import { type NextRequest, NextResponse } from 'next/server'
import { loadBenchmarkSeries, loadEngineState } from '@/lib/queries'
import { apiReadAuthCtx } from '@/lib/services/api-auth'
import { xirr } from '@/lib/engine/attribution'
import { performanceBetween, performancePresetRange } from '@/lib/engine/period-performance'
import { riskMetrics } from '@/lib/engine/risk'
import { alignBenchmark, BENCHMARK_INDICES, DEFAULT_BENCHMARK_SYMBOL } from '@/lib/engine/benchmark'
import { scopeTradingDayLedger } from '@/lib/engine/trading-day'
import { latestTradingDayReturn, loadTradingDayInputs, tradingDayPortfolio, tradingDayXirrFlows, tradingDayXirrTerminalValue } from '@/lib/services/trading-day-performance'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * GET /api/performance
 *
 * 本钱 Life Capital APP 的专用端点（与 /api/monthly-summary、/api/monthly-trend、
 * /api/assets 互补）。只返回可投资组合的收益归因与风险指标，不暴露交易流水。
 *
 * 认证：Bearer Token (PORTFOLIO_API_KEY 环境变量)
 * 与 Web UI 的 Cookie 会话并行，互不干扰。
 *
 * 投入、损益、TWR 和风险指标复用看盘市场交易日序列。
 * XIRR 使用实际现金流日期和请求时点估值。
 */
export async function GET(req: NextRequest) {
  const auth = await apiReadAuthCtx(req)
  if (!auth.ctx) return NextResponse.json({ error: auth.error }, { status: auth.status })
  const ctx = auth.ctx

  const now = new Date()
  const state = await loadEngineState(ctx)
  const inputs = await loadTradingDayInputs(state, now)
  const series = tradingDayPortfolio(inputs)
  const asOfDate = latestTradingDayReturn(series)?.date ?? series.at(-1)?.date ?? null
  const range = performancePresetRange('ALL', now, series[0]?.date)
  const endDate = asOfDate ?? range.endDate
  const performance = performanceBetween(series, range.startDate, endDate, range.label)
  const endpoint = series.find((point) => point.date === endDate)
  const contributionsNow = endpoint?.contributions ?? 0
  const ledger = scopeTradingDayLedger(inputs.ledger, new Set(inputs.assets.map((asset) => asset.id)))
  const xirrValue = xirr(
    tradingDayXirrFlows(ledger, state.ledgerTxs, inputs.rateAt, now),
    tradingDayXirrTerminalValue(state, now),
    now,
  )
  const risk = riskMetrics(performance.curve)
  const requestedBenchmark = req.nextUrl.searchParams.get('benchmark')
  const benchmarkSymbol = BENCHMARK_INDICES.some((item) => item.symbol === requestedBenchmark)
    ? requestedBenchmark!
    : DEFAULT_BENCHMARK_SYMBOL
  const benchmarkStart = new Date(`${performance.curve[0]?.date ?? range.startDate}T00:00:00Z`)
  benchmarkStart.setUTCDate(benchmarkStart.getUTCDate() - 10)
  const benchmark = performance.curve.length > 0
    ? await loadBenchmarkSeries(benchmarkSymbol, benchmarkStart, new Date(`${endDate}T23:59:59Z`))
    : []
  const benchmarkCurve = alignBenchmark(performance.curve.map((point) => point.date), benchmark)

  return NextResponse.json({
    dateBasis: 'market',
    asOfDate,
    contributions: Math.round(contributionsNow),
    investmentReturn: Math.round(performance.amount ?? 0),
    twrCumulative: performance.pct,
    twrAnnualized: performance.annualizedPct,
    twrBasisDate: performance.twrBasisDate,
    twrAsOfDate: performance.twrAsOfDate,
    twrStatus: performance.twrStatus,
    xirr: xirrValue,
    xirrStatus: xirrValue == null ? 'UNAVAILABLE' : 'AVAILABLE',
    xirrAsOf: now.toISOString(),
    maxDrawdown: risk.maxDrawdown,
    annualizedVolatility: risk.volatility,
    benchmarkSymbol,
    curve: performance.curve.map((point, index) => ({
      date: point.date,
      pct: point.pct,
      mwrPct: point.mwrPct,
      benchmarkPct: benchmarkCurve[index] ?? null,
      valuationStatus: point.valuationStatus ?? null,
    })),
  })
}
