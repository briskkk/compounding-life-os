import { isInvestableAsset } from '@/lib/asset-classification'
import { prisma } from '@/lib/db'
import { xirrFlowsFromTxs } from '@/lib/engine/attribution'
import { foldTransactionsAt, pendingFundPurchasesAt, pendingSettlementsAt, roundMoney, type LedgerTx } from '@/lib/engine/ledger'
import { buildAssetPerformanceSeries, type AssetNavPoint } from '@/lib/engine/asset-performance'
import { performanceBetween, type PerformancePoint } from '@/lib/engine/period-performance'
import { reviewRange, reviewRelevantAssetIds, type ReviewPeriod } from '@/lib/engine/review'
import { valuePositions } from '@/lib/engine/valuation'
import { isReturnObservation, type ValuationGap } from '@/lib/engine/valuation-status'
import type { AssetInfo } from '@/lib/engine/types'
import { REPORT_DAY_MS, scopeTradingDayLedger, tradingDayCutoff, tradingDayKey, tradingDayLedger, tradingDayStamp, tradingMarketClosed } from '@/lib/engine/trading-day'
import { dateKeyAt } from '@/lib/engine/watch-market'
import { fxValuation, loadFxSeries } from '@/lib/market/fx'
import { simulatedAllowed } from '@/lib/market'
import { loadAssetPriceSeries, priceObservationAtFn, type PriceObservation, type PriceSeries } from '@/lib/market/persist'
import type { QuoteData } from '@/lib/market/provider'
import { assetTracksGoldBenchmark } from '@/lib/market/gold'
import type { EngineState } from '@/lib/queries'
import { computeWealthSeries } from '@/lib/snapshots'

/** 找出指定日期之前最近的开市交易日（跳过周末与已知休市日），供缺 T-1 日线时以实时昨收锚定基线。 */
export function previousOpenTradingDay(
  asset: Pick<AssetInfo, 'symbol' | 'cls'>,
  day: string,
): string | null {
  const start = tradingDayStamp(day)
  if (!Number.isFinite(start)) return null
  for (let i = 1; i <= 14; i++) {
    const candidate = tradingDayKey(start - i * REPORT_DAY_MS)
    if (!tradingMarketClosed(asset, candidate)) return candidate
  }
  return null
}

/** 统一封装已落库价格与实时报价/昨收锚点，保证 observationAt 与 navPoints 始终同源。 */
export function buildTradingDayPriceLookup({
  marketAssets,
  prices,
  quotes,
  today,
}: {
  marketAssets: Pick<AssetInfo, 'symbol' | 'cls'>[]
  prices: Map<string, PriceSeries>
  quotes: Map<string, QuoteData>
  today: string
}) {
  const storedAt = priceObservationAtFn(prices)
  const recent = tradingDayKey(tradingDayStamp(today) - 4 * REPORT_DAY_MS)
  const updates = new Map<string, PriceObservation>()
  const prevCloseAnchors = new Map<string, PriceObservation>()
  for (const asset of marketAssets) {
    const quote = quotes.get(asset.symbol)
    const day = quote?.tradingDate
    if (!quote || !day || day > today || quote.price <= 0 || !Number.isFinite(quote.price)
      || !Number.isFinite(tradingDayStamp(day)) || quote.source.startsWith('PERSISTED:')
      || (quote.kind === 'SIMULATED' && !simulatedAllowed())) continue
    const official = asset.cls === 'FUND' && quote.kind === 'OFFICIAL_NAV'
    const stored = storedAt(asset.symbol, new Date(tradingDayStamp(day)))
    if ((!official && (day < recent || quote.freshness === 'STALE' || quote.suspended === true || tradingMarketClosed(asset, day))) || stored?.valuationDate === day) continue
    updates.set(asset.symbol, { close: quote.price, valuationDate: day, source: quote.source, live: !official })
    // T-1 日线尚未落库时，用同一实时报价的昨收锚定上一开市日，避免把两天涨跌混算进当日。
    // 基金估算的 prevClose 可能来自滞后的 T-2 官方净值（QDII），只认显式 prevCloseDate，绝不伪造 T-1 已结算点。
    if (!official && Number.isFinite(quote.prevClose) && quote.prevClose > 0) {
      const prevDay = asset.cls === 'FUND'
        ? (quote.prevCloseDate && Number.isFinite(tradingDayStamp(quote.prevCloseDate)) && quote.prevCloseDate < day
          ? quote.prevCloseDate
          : null)
        : previousOpenTradingDay(asset, day)
      if (prevDay) {
        const prevStored = storedAt(asset.symbol, new Date(tradingDayStamp(prevDay)))
        if (!prevStored || prevStored.valuationDate < prevDay) {
          prevCloseAnchors.set(asset.symbol, { close: quote.prevClose, valuationDate: prevDay, source: quote.source, live: false })
        }
      }
    }
  }
  function observationAt(symbol: string, date: Date) {
    const dayKey = tradingDayKey(date.getTime())
    const stored = storedAt(symbol, date)
    const update = updates.get(symbol)
    if (update && update.valuationDate <= dayKey
      && (!stored || stored.valuationDate < update.valuationDate)) return update
    const anchor = prevCloseAnchors.get(symbol)
    if (anchor && anchor.valuationDate <= dayKey
      && (!stored || stored.valuationDate < anchor.valuationDate)) return anchor
    return stored
  }
  function navPoints(symbol: string): AssetNavPoint[] {
    const series = prices.get(symbol)
    const points: AssetNavPoint[] = series?.valuationDates.map((date, index) => ({
      date, nav: series.closes[index], source: series.sources[index],
    })) ?? []
    const anchor = prevCloseAnchors.get(symbol)
    if (anchor) points.push({
      date: anchor.valuationDate, nav: anchor.close, source: anchor.source, valuationStatus: 'SETTLED',
    })
    const update = updates.get(symbol)
    if (update) points.push({
      date: update.valuationDate, nav: update.close, source: update.source, valuationStatus: update.live ? 'LIVE' : 'SETTLED',
    })
    if (anchor || update) points.sort((a, b) => a.date.localeCompare(b.date))
    return points
  }
  return { observationAt, navPoints }
}

export async function loadTradingDayInputs(state: EngineState, now: Date, assetId?: string) {
  const assets = assetId == null ? state.assets.filter(isInvestableAsset) : state.assets.filter((asset) => asset.id === assetId)
  const marketAssets = assets.filter((asset) => asset.cls !== 'CASH' && (!asset.manual || assetTracksGoldBenchmark(asset)))
  const [prices, rates] = await Promise.all([
    loadAssetPriceSeries(prisma, marketAssets, 'market'),
    assets.some((asset) => asset.currency === 'USD' || asset.currency === 'HKD')
      ? loadFxSeries(prisma)
      : new Map(),
  ])
  const { rateAt, fxChangedAt } = fxValuation(rates, {
    USDCNY: state.currencyRates.USD, HKDCNY: state.currencyRates.HKD,
  })
  const today = dateKeyAt(now)
  const { observationAt, navPoints } = buildTradingDayPriceLookup({
    marketAssets, prices, quotes: state.quotes, today,
  })
  return { assets, ledger: tradingDayLedger(state.ledgerTxs, state.assets, now), rateAt, fxChangedAt, observationAt, navPoints, today }
}

export function tradingDayXirrFlows(
  ledger: LedgerTx[],
  rawLedger: LedgerTx[],
  rateAt: (currency: string, date: Date) => number,
  now: Date,
  range?: { startDate: string; endDate: string },
) {
  const actualDates = new Map(rawLedger.map((tx) => [tx.id, tx.occurredAt]))
  return xirrFlowsFromTxs(ledger, rateAt, {
    basis: 'market',
    actualDate: (tx) => actualDates.get(tx.id) ?? tx.occurredAt,
    select: (tx) => {
      const actual = actualDates.get(tx.id)
      if (!actual || actual > now) return false
      const day = tradingDayKey(tx.occurredAt.getTime())
      return !range || (day >= range.startDate && day <= range.endDate)
    },
  })
}

/** 请求时点的实际组合终值，出入金及在途不得重复进入 XIRR。 */
export function tradingDayXirrTerminalValue(state: EngineState, now: Date) {
  const assets = new Map(state.assets.filter(isInvestableAsset).map((asset) => [asset.id, asset]))
  const ledger = scopeTradingDayLedger(state.ledgerTxs, new Set(assets.keys()))
  const rateAt = (currency: string) => state.currencyRates[currency as keyof EngineState['currencyRates']] ?? 1
  const actualLedger = ledger.filter((tx) => tx.occurredAt <= now)
  const holdings = valuePositions(foldTransactionsAt(actualLedger, now), assets,
    (symbol) => state.quotes.get(symbol)?.priceCny, rateAt)
  const inTransit = [...pendingFundPurchasesAt(ledger, now), ...pendingSettlementsAt(ledger, now)]
  return roundMoney(holdings.reduce((sum, position) => sum + position.investable, 0)
    + inTransit.reduce((sum, item) => sum + item.amount * rateAt(item.currency), 0))
}

export function tradingDayPortfolio(
  { assets, ledger, rateAt, fxChangedAt, observationAt, today }:
    Omit<Awaited<ReturnType<typeof loadTradingDayInputs>>, 'navPoints' | 'fxChangedAt'>
    & Partial<Pick<Awaited<ReturnType<typeof loadTradingDayInputs>>, 'fxChangedAt'>>,
  recentDays?: number,
) {
  const transactions = scopeTradingDayLedger(ledger, new Set(assets.map((asset) => asset.id)))
  const earliest = transactions.reduce((day, tx) => Math.min(day, tx.occurredAt.getTime()), Infinity)
  if (!Number.isFinite(earliest)) return []
  const start = tradingDayStamp(tradingDayKey(earliest)) - REPORT_DAY_MS
  const end = tradingDayStamp(today)
  const from = new Date(recentDays == null ? start : Math.max(start, end - recentDays * REPORT_DAY_MS))
  const currencies = new Map(assets.map((asset) => [asset.symbol, asset.currency]))
  const points = computeWealthSeries(transactions, assets, [], from, new Date(end),
    (symbol, date) => {
      const observation = observationAt(symbol, date)
      return observation ? observation.close * rateAt(currencies.get(symbol) ?? 'CNY', date) : undefined
    }, rateAt, observationAt, 'market', fxChangedAt,
  )
  // 有完整人民币现金账本时，可在出入金时点直接还原资产。混合投资组合通常只有日终行情。
  const cashByDay = new Map<string, LedgerTx[]>()
  if (transactions.every((tx) => tx.assetClass === 'CASH' && tx.currency === 'CNY' && !tx.internal
    && ['DEPOSIT', 'WITHDRAW', 'DIVIDEND', 'INTEREST'].includes(tx.type))) {
    for (const tx of transactions) {
      const day = tradingDayKey(tx.occurredAt.getTime())
      const entries = cashByDay.get(day) ?? []
      entries.push(tx)
      cashByDay.set(day, entries)
    }
  }
  return points.map((point, index): PerformancePoint => {
    const date = tradingDayKey(point.date.getTime())
    const flows = cashByDay.get(date)
    let balance = points[index - 1]?.investable ?? 0
    const flowValuations: NonNullable<PerformancePoint['flowValuations']> = []
    if (flows && index > 0) {
      for (const tx of flows) {
        const change = tx.type === 'WITHDRAW' ? -tx.amount : tx.amount
        if (tx.type === 'DEPOSIT' || tx.type === 'WITHDRAW') flowValuations.push({ valueBefore: balance, amount: change })
        balance = roundMoney(balance + change)
      }
    }
    return {
      date,
      netWorth: point.investable,
      contributions: point.contributions,
      valuationStatus: point.valuationStatus,
      valuationCoverage: point.valuationCoverage,
      latestValuationDate: point.latestValuationDate,
      valuationGaps: JSON.parse(point.valuationDetails) as ValuationGap[],
      ...(flowValuations.length > 0 && balance === point.investable ? { flowValuations } : {}),
    }
  })
}

export function latestTradingDayReturn(series: PerformancePoint[]) {
  const last = series.findLast((point) => isReturnObservation(point.valuationStatus))
  if (!last) return null
  return performanceBetween(series, last.date, last.date).curve.find((point) => point.date === last.date) ?? null
}

export type TradingDayInputs = Awaited<ReturnType<typeof loadTradingDayInputs>>

/**
 * 看盘顶部「组合当日盈亏」与桌面 glance 共用的交易日选择。
 * 最新视图取最近一个收益观察日；短窗口同时含该日和更早的收益观察时不再回放全历史。
 */
export function selectTradingDay(inputs: TradingDayInputs, selectedDate: string | null) {
  const observations = (points: ReturnType<typeof tradingDayPortfolio>) => points
    .filter((point) => isReturnObservation(point.valuationStatus))
    .map((point) => point.date)
  const recent = tradingDayPortfolio(inputs, 14)
  const recentDates = observations(recent)
  const recentDay = selectedDate ?? recentDates.at(-1)
  // Reuse the short window when it contains both the selected day and its return anchor.
  const useRecent = recentDay != null && recent.some((point) => point.date === recentDay)
    && recentDates.some((date) => date < recentDay)
  const series = useRecent ? recent : tradingDayPortfolio(inputs)
  const dates = useRecent ? recentDates : observations(series)
  const latest = dates.at(-1) ?? null
  const day = selectedDate ?? latest
  const report = day ? performanceBetween(series, day, day).curve.find((point) => point.date === day) ?? null : null
  return {
    report,
    dates: {
      selected: selectedDate,
      latest,
      previous: day ? dates.findLast((date) => date < day) ?? null : null,
      next: day ? dates.find((date) => date > day) ?? null : null,
    },
  }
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
      currencyRateChanged: (date) => inputs.fxChangedAt(asset.currency, date),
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
