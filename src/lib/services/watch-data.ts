import { loadEngineState } from '@/lib/queries'
import { prisma } from '@/lib/db'
import { scopedDb, type FamilyCtx } from '@/lib/scoped'
import { cnyRateFor } from '@/lib/market/fx'
import { strategyTradingDayReturns } from '@/lib/group-performance'
import { mergePositionsByAsset } from '@/lib/engine/merge'
import { dailyTradeActivities, type DailyTradeActivity } from '@/lib/engine/daily-trades'
import { foldTransactionsAt, pendingFundPurchasesAt, pendingSettlementsAt, positionKey, roundMoney } from '@/lib/engine/ledger'
import { isPortfolioAssetClass } from '@/lib/asset-classification'
import { performanceBetween } from '@/lib/engine/period-performance'
import { REPORT_DAY_MS, scopeTradingDayLedger, tradingDayCutoff, tradingDayKey, tradingDayStamp, tradingMarketClosed } from '@/lib/engine/trading-day'
import { valuePositions } from '@/lib/engine/valuation'
import { isReturnObservation } from '@/lib/engine/valuation-status'
import { dateKeyAt } from '@/lib/engine/watch-market'
import { loadTradingDayInputs, tradingDayPortfolio } from '@/lib/services/trading-day-performance'
import { loadTradingDayPositions } from '@/lib/services/trading-day-positions'
import { assetTracksGoldBenchmark, marketPriceSymbol } from '@/lib/market/gold'

import type { StaticRow, WatchHolding } from '@/lib/engine/watch-holdings'

function selectTradingDay(inputs: Awaited<ReturnType<typeof loadTradingDayInputs>>, selectedDate: string | null) {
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

export async function loadWatchData(ctx: FamilyCtx, requestedDate?: string | string[]) {
  const now = new Date()
  const today = dateKeyAt(now)
  const stamp = typeof requestedDate === 'string' ? tradingDayStamp(requestedDate) : NaN
  const selectedDate = typeof requestedDate === 'string' && requestedDate <= today && Number.isFinite(stamp)
    && tradingDayKey(stamp) === requestedDate ? requestedDate : null
  const historical = selectedDate != null
  const [state, assets] = await Promise.all([
    loadEngineState(ctx),
    scopedDb(prisma, ctx).asset.findMany({ select: { id: true, strategyGroup: true } }),
  ])
  const rates = { USDCNY: state.currencyRates.USD, HKDCNY: state.currencyRates.HKD }
  const groups = new Map(assets.map((asset) => [asset.id, asset.strategyGroup]))
  const tradingInputs = await loadTradingDayInputs(state, now)
  const investableById = new Map(tradingInputs.assets.map((asset) => [asset.id, asset]))
  const currencies = new Map(tradingInputs.assets.map((asset) => [asset.symbol, asset.currency]))
  const { report, dates } = selectTradingDay(tradingInputs, selectedDate)
  const session = await loadTradingDayPositions(state, now, tradingInputs, report)
  const reportDay = report?.date
  const reportDate = reportDay ? new Date(tradingDayStamp(reportDay)) : null
  const cutoff = reportDay ? tradingDayCutoff(reportDay) : null
  const reportIds = new Set(tradingInputs.ledger.filter((tx) => tx.id != null && reportDate && cutoff
    && tx.occurredAt >= reportDate && tx.occurredAt <= cutoff).map((tx) => tx.id))
  const assetsById = new Map(state.assets.map((asset) => [asset.id, asset]))
  const reportPositions = cutoff ? foldTransactionsAt(tradingInputs.ledger, cutoff) : []
  const reportQuantities = new Map<string, number>()
  for (const { assetId, quantity } of reportPositions) {
    reportQuantities.set(assetId, (reportQuantities.get(assetId) ?? 0) + quantity)
  }
  const activitiesByAsset = new Map<string, DailyTradeActivity>()
  if (reportDay && reportDate) {
    const daily = state.ledgerTxs.filter((tx) => tx.id != null && reportIds.has(tx.id))
    const byPosition = dailyTradeActivities(daily, assetsById, () => reportDay,
      (currency) => tradingInputs.rateAt(currency, reportDate), now, reportDay)
    for (const tx of daily) {
      const key = positionKey(tx.accountId, tx.assetId)
      const activity = byPosition.get(key)
      if (!activity) continue
      byPosition.delete(key)
      const total = activitiesByAsset.get(tx.assetId) ?? { tradingDate: reportDay, quantityDelta: 0, cashFlowCny: 0, trades: [] }
      total.quantityDelta += activity.quantityDelta
      total.cashFlowCny += activity.cashFlowCny
      total.trades?.push(...(activity.trades ?? []))
      activitiesByAsset.set(tx.assetId, total)
    }
  }

  const historicalPositions = reportDate && historical ? valuePositions(
    reportPositions, investableById,
    (symbol) => {
      const observation = tradingInputs.observationAt(symbol, reportDate)
      const currency = currencies.get(symbol) ?? 'CNY'
      return observation && observation.close * tradingInputs.rateAt(currency, reportDate)
    }, tradingInputs.rateAt, reportDate,
  ) : []
  const historicalHeldIds = historical ? new Set([
    ...historicalPositions.filter((position) => Math.abs(position.quantity) > 1e-9 || position.value > 0).map((position) => position.assetId),
    ...session.byAsset.keys(), ...activitiesByAsset.keys(),
  ]) : undefined
  const hasReturn = !historical || report?.dailyAmount != null
  const groupReturns = hasReturn && reportDay ? strategyTradingDayReturns(
    state, tradingInputs.assets.map((asset) => ({ ...asset, strategyGroup: groups.get(asset.id) })),
    tradingInputs, historical && reportDate ? reportDate : now, reportDay, historicalHeldIds,
  ) : []
  const valued = historical ? historicalPositions : state.valued
  const mergedPositions = mergePositionsByAsset(valued.filter((position) => isPortfolioAssetClass(position.asset.cls)))
  const mergedById = new Map(mergedPositions.map((position) => [position.assetId, position]))
  const previousReportDate = reportDate && new Date(reportDate.getTime() - REPORT_DAY_MS)
  const holdings: WatchHolding[] = tradingInputs.assets.flatMap((asset) => {
    const v = mergedById.get(asset.id)
    const qty = v?.quantity ?? 0
    const reportQty = reportQuantities.get(asset.id) ?? 0
    const dailyActivity = activitiesByAsset.get(asset.id)
    const mark = hasReturn ? session.byAsset.get(asset.id) : undefined
    if ((asset.manual && (!assetTracksGoldBenchmark(asset) || (v?.priceSource !== 'MARKET' && !reportQty && !dailyActivity)))
      || asset.cls === 'CASH' || (Math.abs(qty) <= 1e-9 && Math.abs(reportQty) <= 1e-9 && !dailyActivity && !mark)) return []
    const quote = state.quotes.get(asset.symbol)
    const observation = reportDate ? tradingInputs.observationAt(asset.symbol, reportDate) : undefined
    // Exact reporting day only. The next morning's quotes cannot rewrite yesterday's mark.
    const onDay = observation?.valuationDate === reportDay ? observation : undefined
    const preceding = previousReportDate && tradingInputs.observationAt(asset.symbol, previousReportDate)
    const closed = reportDay != null && tradingMarketClosed(asset, reportDay)
    const fxOnly = reportDate != null && mark != null && tradingInputs.fxChangedAt(asset.currency, reportDate)
    const historicalPrice = v?.priceSource === 'MARKET' || !v ? observation : undefined
    const reportRate = tradingInputs.rateAt(asset.currency, reportDate ?? undefined)
    const reportPrevious = preceding?.close ?? (onDay?.live && quote?.tradingDate === reportDay ? quote?.prevClose ?? null : null)
    return {
      assetId: asset.id,
      symbol: asset.symbol,
      quoteSymbol: marketPriceSymbol(asset),
      strategyGroup: groups.get(asset.id),
      name: asset.name,
      cls: asset.cls,
      currency: asset.currency,
      qty,
      dailyActivity,
      reportQty,
      reportPnl: mark?.amount ?? null,
      reportPnlBasis: mark?.basis ?? null,
      reportPrice: (onDay ?? (closed || fxOnly ? observation : undefined))?.close ?? null,
      reportPrevious,
      reportRate,
      reportQuoteStatus: closed && !onDay ? 'market-closed' : fxOnly && !onDay ? 'missing' : onDay?.source === 'SIMULATED' ? 'simulated'
        : historical && !onDay ? 'missing' : historical && onDay?.live ? 'estimate'
        : asset.cls === 'FUND' ? onDay?.live ? 'estimate' : 'nav' : 'market',
      rateToCny: historical ? reportRate : cnyRateFor(asset.symbol, rates),
      prevClose: historical ? reportPrevious : quote?.prevClose ?? null,
      price: historical ? historicalPrice?.close ?? null : quote?.price ?? null,
      tradingDate: historical ? historicalPrice?.valuationDate ?? null : quote?.tradingDate ?? null,
      source: historical ? historicalPrice?.source ?? null : quote?.source ?? null,
      fallbackValueCny: v?.value ?? 0,
      priceSource: v?.priceSource ?? 'COST',
    }
  })

  const marketAssetIds = new Set(holdings.map((holding) => holding.assetId))
  // 无分时数据的持仓（现金/手动/房产）——以常数计入组合曲线
  const staticPositions = mergedPositions.filter(
    (v) => !marketAssetIds.has(v.assetId) && (Math.abs(v.quantity) > 1e-9 || v.value > 0
      || (historical && hasReturn && Math.abs(session.byAsset.get(v.assetId)?.amount ?? 0) >= 0.01))
      && (v.asset.manual || v.asset.cls === 'CASH' || v.asset.cls === 'REAL_ESTATE'),
  )
  const historicalLedger = historical && cutoff ? scopeTradingDayLedger(tradingInputs.ledger, new Set(investableById.keys())) : []
  const purchases = historical ? (cutoff ? pendingFundPurchasesAt(historicalLedger, cutoff, true) : []) : state.pendingFundPurchases
  const settlements = historical ? (cutoff ? pendingSettlementsAt(historicalLedger, cutoff, true) : []) : state.pendingSettlements
  const inTransit = historical && reportDate ? roundMoney([...purchases, ...settlements]
    .reduce((sum, item) => sum + item.amount * tradingInputs.rateAt(item.currency, reportDate), 0)) : historical ? 0 : state.inTransit
  const staticValueCny = staticPositions.reduce((s, v) => s + v.value, 0) + inTransit
  const staticInvestableValueCny = staticPositions.reduce((s, v) => s + v.investable, 0) + inTransit
  const staticRows: StaticRow[] = [
    ...staticPositions.map((v) => ({
      assetId: v.assetId,
      strategyGroup: groups.get(v.assetId),
      reportPnl: hasReturn ? session.byAsset.get(v.assetId)?.amount ?? null : null,
      strategyStatus: v.asset.cls === 'CASH' ? 'cash' as const : v.investable > 0 ? 'manual' as const : undefined,
      symbol: v.asset.symbol,
      name: v.asset.name,
      note:
        v.priceSource === 'COST'
          ? '按成本计值 · 无分时数据'
          : `${v.asset.cls === 'CASH' ? '现金' : '手工估值'} · 无分时数据`,
      valueCny: v.value,
      priceSource: v.priceSource,
    })).filter((row) => Math.abs(row.valueCny) >= 0.01 || (historical && Math.abs(row.reportPnl ?? 0) >= 0.01)),
    ...(Math.abs(inTransit) >= 0.01 ? [{
      assetId: null,
      symbol: 'IN-TRANSIT',
      name: '在途资产',
      note: `申购待确认 ${purchases.length} 笔 · 赎回待到账 ${settlements.length} 笔`,
      valueCny: inTransit,
      priceSource: 'FACE' as const,
      sourceLabel: '账本在途',
    }] : []),
  ]

  return { today, dates, holdings, report, groupReturns, staticRows, staticValueCny, staticInvestableValueCny }
}
