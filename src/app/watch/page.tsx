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
import { dailyTradeActivities, hasDailyPositionActivity, isCurrentDailyTrade, transactionTradingDate, type DailyTradeActivity } from '@/lib/engine/daily-trades'
import { positionKey } from '@/lib/engine/ledger'
import { parseWatchClassFilter, parseWatchSort } from '@/lib/engine/watch-filter'
import { isPortfolioAssetClass } from '@/lib/asset-classification'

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
  const strategyQuotes = await loadStrategyDayQuotes(state, now)
  const strategyDay = prepareStrategyDay(state, new Map(assets.map((asset) => [asset.id, asset.strategyGroup])), strategyQuotes, now)
  const mergedPositions = mergePositionsByAsset(state.valued.filter((position) => isPortfolioAssetClass(position.asset.cls)))
  // 报价冷启动可能仍是上一交易日。预先带上当前窗口内各场交易调整，供客户端新报价按日匹配。
  const assetsById = new Map(state.assets.map((asset) => [asset.id, asset]))
  const tradeDates = new Set(state.ledgerTxs.flatMap((tx) => {
    const asset = assetsById.get(tx.assetId)
    return asset && isCurrentDailyTrade(tx, asset, now) ? [transactionTradingDate(tx, asset)] : []
  }))
  const activitiesByAsset = new Map<string, DailyTradeActivity[]>()
  for (const date of tradeDates) {
    const byPosition = dailyTradeActivities(state.ledgerTxs, assetsById, () => date,
      (currency) => state.currencyRates[currency as keyof typeof state.currencyRates] ?? 1, now)
    for (const position of state.valued) {
      const activity = byPosition.get(positionKey(position.accountId, position.assetId))
      if (!activity) continue
      const activities = activitiesByAsset.get(position.assetId) ?? []
      const existing = activities.find((item) => item.tradingDate === date)
      if (existing) {
        existing.quantityDelta += activity.quantityDelta
        existing.cashFlowCny += activity.cashFlowCny
        existing.trades = [...(existing.trades ?? []), ...(activity.trades ?? [])]
      } else activities.push({ ...activity, trades: [...(activity.trades ?? [])] })
      activitiesByAsset.set(position.assetId, activities)
    }
  }

  // 行情类持仓（股票/ETF/基金/黄金）——参与曲线与实时估值表
  const marketPositions = mergedPositions.filter(
    (v) => (hasDailyPositionActivity(v) || activitiesByAsset.has(v.assetId)) && !v.asset.manual && v.asset.cls !== 'CASH' && v.asset.cls !== 'REAL_ESTATE',
  )
  const holdings: WatchHolding[] = marketPositions.map((v) => {
    const quote = state.quotes.get(v.asset.symbol)
    return {
      assetId: v.assetId,
      symbol: v.asset.symbol,
      name: v.asset.name,
      cls: v.asset.cls,
      currency: v.asset.currency,
      qty: v.quantity,
      dailyActivities: activitiesByAsset.get(v.assetId),
      rateToCny: cnyRateFor(v.asset.symbol, rates),
      prevClose: quote?.prevClose ?? null,
      price: quote?.price ?? null,
      tradingDate: quote?.tradingDate ?? null,
      source: quote?.source ?? null,
      fallbackValueCny: v.value,
      priceSource: v.priceSource,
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
