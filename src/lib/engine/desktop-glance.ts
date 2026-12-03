import type { EngineQuote, EngineState } from '@/lib/queries'
import type { PerformanceCurvePoint } from './period-performance'
import { roundMoney } from './ledger'

export type DesktopValuationStatus = 'LIVE' | 'ESTIMATED' | 'SETTLED' | 'PARTIAL' | 'UNAVAILABLE'

const UNPROVABLE_QUOTE_KINDS = new Set(['SIMULATED', 'MODEL_ESTIMATE', 'SINA_ESTIMATE'])

/** 看盘顶部同一笔市场交易日收益。金额、百分比基准、覆盖和 asOfDate 都取自该点。 */
export function buildDesktopGlance(
  state: Pick<EngineState, 'netWorth' | 'investable' | 'quotes'>,
  now: Date,
  report: PerformanceCurvePoint | null,
) {
  const ratio = report?.valuationCoverage
  return {
    netWorth: {
      netWorth: state.netWorth,
      investable: state.investable,
      dayPnl: report?.dailyAmount == null ? null : roundMoney(report.dailyAmount),
      dayPct: report?.dailyPct == null ? null : roundMoney(report.dailyPct * 100),
    },
    valuation: {
      asOfDate: report?.date ?? null,
      quoteAsOf: earliestQuoteAsOf(state.quotes.values(), now, report?.date ?? null),
      syncedAt: now.toISOString(),
      status: glanceStatus(report),
      coveragePct: ratio == null || !Number.isFinite(ratio) ? null : Math.max(0, Math.min(100, ratio * 100)),
    },
  }
}

function glanceStatus(report: PerformanceCurvePoint | null): DesktopValuationStatus {
  if (!report) return 'UNAVAILABLE'
  switch (report.valuationStatus) {
    case 'PARTIAL': return 'PARTIAL'
    case 'SETTLED': return 'SETTLED'
    case 'LIVE': return 'LIVE'
    case 'CLOSED':
    case 'NO_UPDATE':
    case 'FLOW_ONLY': return 'UNAVAILABLE'
    default: return 'ESTIMATED'
  }
}

/** 只接受该市场交易日上、且全部都能证明时点的报价；不能证明则整列留空。 */
function earliestQuoteAsOf(quotes: Iterable<EngineQuote>, now: Date, marketDay: string | null): string | null {
  if (!marketDay) return null
  const onDay = [...quotes].filter((quote) => quote.tradingDate === marketDay)
  if (onDay.length === 0) return null
  const times = onDay.map((quote) => provableQuoteTime(quote, now))
  if (times.some((time) => time == null)) return null
  return new Date(Math.min(...times as number[])).toISOString()
}

function provableQuoteTime(quote: EngineQuote, now: Date): number | null {
  if (!quote.freshness || quote.freshness === 'UNKNOWN' || (quote.kind && UNPROVABLE_QUOTE_KINDS.has(quote.kind))) return null
  const time = Date.parse(quote.asOf)
  return Number.isFinite(time) && time <= now.getTime() ? time : null
}
