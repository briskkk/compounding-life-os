// 看盘：当日组合收益曲线（分钟级）、分组表现与实时估值
import { loadEngineState } from '@/lib/queries'
import { getSession } from '@/lib/session'
import { prisma } from '@/lib/db'
import { scopedDb } from '@/lib/scoped'
import { prepareStrategyDay } from '@/lib/engine/strategy-groups'
import { loadStrategyDayQuotes } from '@/lib/strategy-day-quotes'
import './strategy-groups.css'
import { cnyRateFor } from '@/lib/market/fx'
import { SetupScreen } from '@/components/ui'
import { WatchClient, type WatchHolding, type StaticRow } from '@/components/watch-client'
import { mergePositionsByAsset } from '@/lib/engine/merge'
import { dailyTradeActivities, type DailyTradeActivity } from '@/lib/engine/daily-trades'
import { foldTransactionsAt, positionKey } from '@/lib/engine/ledger'
import { parseWatchClassFilter, parseWatchSort } from '@/lib/engine/watch-filter'
import { isPortfolioAssetClass } from '@/lib/asset-classification'
import { dateKeyAt } from '@/lib/engine/watch-market'
import { REPORT_DAY_MS, tradingDayCutoff, tradingDayStamp } from '@/lib/engine/trading-day'
import { latestTradingDayReturn, loadTradingDayInputs, tradingDayPortfolio } from '@/lib/services/trading-day-performance'

export const dynamic = 'force-dynamic'

export default async function WatchPage({
  searchParams,
}: {
  searchParams: Promise<{ sort?: string; q?: string; cls?: string; excl?: string }>
}) {
  const [ctx, sp] = await Promise.all([getSession(), searchParams])
  if (!ctx) return <SetupScreen />
  const [state, assets] = await Promise.all([
    loadEngineState(ctx),
    scopedDb(prisma, ctx).asset.findMany({ select: { id: true, strategyGroup: true } }),
  ])
  const rates = { USDCNY: state.currencyRates.USD, HKDCNY: state.currencyRates.HKD }
  const now = new Date()
  const [strategyQuotes, tradingInputs] = await Promise.all([loadStrategyDayQuotes(state, now), loadTradingDayInputs(state, now)])
  const strategyDay = prepareStrategyDay(state, new Map(assets.map((asset) => [asset.id, asset.strategyGroup])), strategyQuotes, now)
  const recentReport = latestTradingDayReturn(tradingDayPortfolio(tradingInputs, 14))
  const report = recentReport?.dailyAmount != null ? recentReport : latestTradingDayReturn(tradingDayPortfolio(tradingInputs))
  const reportDay = report?.date
  const reportDate = reportDay ? new Date(tradingDayStamp(reportDay)) : null
  const reportIds = new Set(tradingInputs.ledger.filter((tx) => tx.id != null).map((tx) => tx.id))
  const assetsById = new Map(state.assets.map((asset) => [asset.id, asset]))
  const reportPositions = reportDay ? foldTransactionsAt(tradingInputs.ledger, tradingDayCutoff(reportDay)) : []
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

  const mergedPositions = mergePositionsByAsset(state.valued.filter((position) => isPortfolioAssetClass(position.asset.cls)))
  const mergedById = new Map(mergedPositions.map((position) => [position.assetId, position]))
  const holdings: WatchHolding[] = tradingInputs.assets.flatMap((asset) => {
    const v = mergedById.get(asset.id)
    const qty = v?.quantity ?? 0
    const reportQty = reportQuantities.get(asset.id) ?? 0
    const dailyActivity = activitiesByAsset.get(asset.id)
    if (asset.manual || asset.cls === 'CASH' || (Math.abs(qty) <= 1e-9 && Math.abs(reportQty) <= 1e-9 && !dailyActivity)) return []
    const quote = state.quotes.get(asset.symbol)
    const observation = reportDate ? tradingInputs.observationAt(asset.symbol, reportDate) : undefined
    // Exact reporting day only. The next morning's quotes cannot rewrite yesterday's mark.
    const onDay = observation?.valuationDate === reportDay ? observation : undefined
    const preceding = reportDate && tradingInputs.observationAt(asset.symbol, new Date(reportDate.getTime() - REPORT_DAY_MS))
    return {
      assetId: asset.id,
      symbol: asset.symbol,
      name: asset.name,
      cls: asset.cls,
      currency: asset.currency,
      qty,
      dailyActivity,
      reportQty,
      reportPrice: onDay?.close ?? null,
      reportPrevious: preceding?.close ?? (onDay?.live && quote?.tradingDate === reportDay ? quote?.prevClose ?? null : null),
      reportRate: tradingInputs.rateAt(asset.currency, reportDate ?? undefined),
      rateToCny: cnyRateFor(asset.symbol, rates),
      prevClose: quote?.prevClose ?? null,
      price: quote?.price ?? null,
      tradingDate: quote?.tradingDate ?? null,
      source: quote?.source ?? null,
      fallbackValueCny: v?.value ?? 0,
      priceSource: v?.priceSource ?? 'COST',
    }
  })

  // 无分时数据的持仓（现金/手动/房产）——以常数计入组合曲线
  const staticPositions = mergedPositions.filter(
    (v) => Math.abs(v.quantity) > 1e-9 && (v.asset.manual || v.asset.cls === 'CASH' || v.asset.cls === 'REAL_ESTATE'),
  )
  const staticValueCny = staticPositions.reduce((s, v) => s + v.value, 0) + state.inTransit
  const staticInvestableValueCny = staticPositions.reduce((s, v) => s + v.investable, 0) + state.inTransit
  const staticRows: StaticRow[] = [
    ...staticPositions.map((v) => ({
      assetId: v.assetId,
      symbol: v.asset.symbol,
      name: v.asset.name,
      note:
        v.priceSource === 'COST'
          ? '按成本计值 · 无分时数据'
          : `${v.asset.cls === 'CASH' ? '现金' : '手工估值'} · 无分时数据`,
      valueCny: v.value,
      priceSource: v.priceSource,
    })).filter((row) => Math.abs(row.valueCny) >= 0.01),
    ...(Math.abs(state.inTransit) >= 0.01 ? [{
      assetId: null,
      symbol: 'IN-TRANSIT',
      name: '在途资产',
      note: `申购待确认 ${state.pendingFundPurchases.length} 笔 · 赎回待到账 ${state.pendingSettlements.length} 笔`,
      valueCny: state.inTransit,
      priceSource: 'FACE' as const,
      sourceLabel: '账本在途',
    }] : []),
  ]

  return (
    <WatchClient
      holdings={holdings}
      report={report}
      loadedDay={dateKeyAt(now)}
      strategyDay={strategyDay}
      staticValueCny={staticValueCny}
      staticInvestableValueCny={staticInvestableValueCny}
      staticRows={staticRows}
      initialSort={parseWatchSort(sp.sort)}
      initialQuery={sp.q ?? ''}
      initialClass={parseWatchClassFilter(sp.cls)}
      initialOnlyExcluded={sp.excl === '1'}
    />
  )
}
