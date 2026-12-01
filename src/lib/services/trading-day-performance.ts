import { isInvestableAsset } from '@/lib/asset-classification'
import { prisma } from '@/lib/db'
import { buildAssetPerformanceSeries, type AssetNavPoint } from '@/lib/engine/asset-performance'
import { performanceBetween, type PerformancePoint } from '@/lib/engine/period-performance'
import { reviewRange, reviewRelevantAssetIds, type ReviewPeriod } from '@/lib/engine/review'
import { isReturnObservation, type ValuationGap } from '@/lib/engine/valuation-status'
import { REPORT_DAY_MS, tradingDayCutoff, tradingDayKey, tradingDayLedger, tradingDayStamp, tradingMarketClosed } from '@/lib/engine/trading-day'
import { dateKeyAt } from '@/lib/engine/watch-market'
import { fxRateAt, loadFxSeries } from '@/lib/market/fx'
import { simulatedAllowed } from '@/lib/market'
import { loadAssetPriceSeries, priceObservationAtFn, type PriceObservation } from '@/lib/market/persist'
import { assetTracksGoldBenchmark } from '@/lib/market/gold'
import type { EngineState } from '@/lib/queries'
import { computeWealthSeries } from '@/lib/snapshots'

export async function loadTradingDayInputs(state: EngineState, now: Date, assetId?: string) {
  const assets = assetId == null ? state.assets.filter(isInvestableAsset) : state.assets.filter((asset) => asset.id === assetId)
  const marketAssets = assets.filter((asset) => asset.cls !== 'CASH' && (!asset.manual || assetTracksGoldBenchmark(asset)))
  const [prices, rates] = await Promise.all([
    loadAssetPriceSeries(prisma, marketAssets, 'market'),
    assets.some((asset) => asset.currency === 'USD' || asset.currency === 'HKD')
      ? loadFxSeries(prisma)
      : new Map(),
  ])
  const rateAt = (currency: string, date?: Date) => fxRateAt(rates, {
    USDCNY: state.currencyRates.USD, HKDCNY: state.currencyRates.HKD,
  }, currency, date)
  const storedAt = priceObservationAtFn(prices)
  const today = dateKeyAt(now)
  const recent = tradingDayKey(tradingDayStamp(today) - 4 * REPORT_DAY_MS)
  const updates = new Map<string, PriceObservation>()
  for (const asset of marketAssets) {
    const quote = state.quotes.get(asset.symbol)
    const day = quote?.tradingDate
    if (!quote || !day || day > today || quote.price <= 0 || !Number.isFinite(quote.price)
      || !Number.isFinite(tradingDayStamp(day)) || quote.source.startsWith('PERSISTED:')
      || (quote.kind === 'SIMULATED' && !simulatedAllowed())) continue
    const official = asset.cls === 'FUND' && quote.kind === 'OFFICIAL_NAV'
    const stored = storedAt(asset.symbol, new Date(tradingDayStamp(day)))
    if ((!official && (day < recent || quote.freshness === 'STALE' || tradingMarketClosed(asset, day))) || stored?.valuationDate === day) continue
    updates.set(asset.symbol, { close: quote.price, valuationDate: day, source: quote.source, live: !official })
  }
  function observationAt(symbol: string, date: Date) {
    const stored = storedAt(symbol, date)
    const update = updates.get(symbol)
    if (update && update.valuationDate <= tradingDayKey(date.getTime())
      && (!stored || stored.valuationDate < update.valuationDate)) return update
    return stored
  }
  function navPoints(symbol: string): AssetNavPoint[] {
    const series = prices.get(symbol)
    const points: AssetNavPoint[] = series?.valuationDates.map((date, index) => ({
      date, nav: series.closes[index], source: series.sources[index],
    })) ?? []
    const update = updates.get(symbol)
    if (update) points.push({
      date: update.valuationDate, nav: update.close, source: update.source, valuationStatus: update.live ? 'LIVE' : 'SETTLED',
    })
    return points
  }
  return { assets, ledger: tradingDayLedger(state.ledgerTxs, state.assets, now), rateAt, observationAt, navPoints, today }
}

export function tradingDayPortfolio(
  { assets, ledger, rateAt, observationAt, today }: Omit<Awaited<ReturnType<typeof loadTradingDayInputs>>, 'navPoints'>,
  recentDays?: number,
) {
  const assetIds = new Set(assets.map((asset) => asset.id))
  const tradeById = new Map(ledger.map((tx) => [tx.id, tx]))
  const transactions = ledger.flatMap((tx) => {
    if (!assetIds.has(tx.assetId)) return []
    const parent = tx.settleOfId ? tradeById.get(tx.settleOfId) : undefined
    // A settlement against a non-investable asset is a cash movement across this report's boundary.
    return [parent && !assetIds.has(parent.assetId) ? { ...tx, internal: false } : tx]
  })
  const earliest = transactions.reduce((day, tx) => Math.min(day, tx.occurredAt.getTime()), Infinity)
  if (!Number.isFinite(earliest)) return []
  const start = tradingDayStamp(tradingDayKey(earliest)) - REPORT_DAY_MS
  const end = tradingDayStamp(today)
  const from = new Date(recentDays == null ? start : Math.max(start, end - recentDays * REPORT_DAY_MS))
  const currencies = new Map(assets.map((asset) => [asset.symbol, asset.currency]))
  return computeWealthSeries(transactions, assets, [], from, new Date(end),
    (symbol, date) => {
      const observation = observationAt(symbol, date)
      return observation ? observation.close * rateAt(currencies.get(symbol) ?? 'CNY', date) : undefined
    }, rateAt, observationAt, 'market',
  ).map((point) => ({
    date: tradingDayKey(point.date.getTime()),
    netWorth: point.investable,
    contributions: point.contributions,
    valuationStatus: point.valuationStatus,
    valuationCoverage: point.valuationCoverage,
    latestValuationDate: point.latestValuationDate,
    valuationGaps: JSON.parse(point.valuationDetails) as ValuationGap[],
  }))
}

export function latestTradingDayReturn(series: PerformancePoint[]) {
  const last = series.findLast((point) => isReturnObservation(point.valuationStatus))
  if (!last) return null
  return performanceBetween(series, last.date, last.date).curve.find((point) => point.date === last.date) ?? null
}

export function currentTradingDayReturn(inputs: Awaited<ReturnType<typeof loadTradingDayInputs>>) {
  const recent = tradingDayPortfolio(inputs, 14)
  const report = latestTradingDayReturn(recent)
  if (report?.dailyAmount != null && recent.some((point) => point.date < report.date && isReturnObservation(point.valuationStatus))) {
    return report
  }
  return latestTradingDayReturn(tradingDayPortfolio(inputs))
}

/** 仅装配组合表现，供不展示逐资产归因的页面使用。 */
export async function loadPortfolioPerformance(state: EngineState, period: ReviewPeriod) {
  const now = new Date()
  const inputs = await loadTradingDayInputs(state, now)
  const series = tradingDayPortfolio(inputs)
  const marketDay = latestTradingDayReturn(series)
  const range = tradingDayReviewRange(marketDay?.date ?? inputs.today, period, now)
  const performance = performanceBetween(series, range.startDate, range.endDate, range.label)
  const endPoint = performance.curve.at(-1)
  return {
    series,
    marketDay,
    performance,
    valuationCoverage: endPoint?.valuationCoverage ?? null,
    latestValuationDate: endPoint?.latestValuationDate ?? null,
    valuationGapCount: endPoint?.valuationGaps?.length ?? 0,
  }
}

export function tradingDayReviewInputs(
  inputs: Awaited<ReturnType<typeof loadTradingDayInputs>>,
  period: ReviewPeriod,
  now: Date,
  selection?: { month?: string; date?: string },
) {
  const portfolioSeries = tradingDayPortfolio(inputs)
  const activeDay = latestTradingDayReturn(portfolioSeries)?.date ?? inputs.today
  const range = tradingDayReviewRange(activeDay, period, now, selection)
  const relevant = reviewRelevantAssetIds(inputs.ledger, range.startDate, range.endDate)
  const eligible = new Set(inputs.assets.map((asset) => asset.id))
  const transactions = inputs.ledger.filter((tx) => eligible.has(tx.assetId) && relevant.has(tx.assetId))
  const assets = inputs.assets.filter((asset) => relevant.has(asset.id)).map((asset) => ({
    assetId: asset.id,
    name: asset.name,
    symbol: asset.symbol,
    cls: asset.cls,
    currency: asset.currency,
    series: buildAssetPerformanceSeries({
      asset, transactions, prices: inputs.navPoints(asset.symbol),
      to: new Date(tradingDayStamp(range.endDate)),
      currencyRate: (date) => inputs.rateAt(asset.currency, date),
      basis: 'market',
    }),
  }))
  return { range, portfolioSeries, assets, transactions, rateAt: inputs.rateAt, cutoff: tradingDayCutoff(range.endDate) }
}

export function tradingDayReviewRange(
  activeDay: string,
  period: ReviewPeriod,
  now: Date,
  selection?: { month?: string; date?: string },
) {
  const reportNow = new Date(tradingDayStamp(activeDay))
  const explicitMonth = period === 'THIS_MONTH' && selection?.month && selection.month !== activeDay.slice(0, 7)
  const explicitDay = period === 'THIS_DAY' && selection?.date && selection.date > activeDay
  return reviewRange(period, explicitMonth || explicitDay ? now : reportNow, selection?.month, selection?.date)
}
