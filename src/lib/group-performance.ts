import { prisma } from './db'
import { scopedDb, type FamilyCtx } from './scoped'
import { loadEngineState } from './queries'
import { isInvestableAsset } from './asset-classification'
import { assetsForPerformanceScope, filterActiveStrategyScopes, performanceScopes, resolvePerformanceScope } from './engine/performance-scope'
import { buildAssetPerformanceSeries, type AssetPerformancePoint, type AssetNavPoint } from './engine/asset-performance'
import { combineAssetPerformanceSeries } from './engine/group-performance'
import type { PerformancePoint } from './engine/period-performance'
import { strategyName, UNASSIGNED_STRATEGY } from './engine/strategy-allocation'
import { strategyScopeName } from './review-workspace'
import type { LedgerTx } from './engine/ledger'
import { latestTradingDayReturn, loadTradingDayInputs, tradingDayPortfolio } from './services/trading-day-performance'

interface GroupSeries {
  key: string
  label: string
  series: PerformancePoint[]
}

export async function getGroupPerformance(ctx: FamilyCtx, scopeKey: string | undefined, forGroupReview = false) {
  const db = scopedDb(prisma, ctx)
  const [rawAssets, state] = await Promise.all([db.asset.findMany(), loadEngineState(ctx)])
  const tradedIds = new Set(state.ledgerTxs.map((tx) => tx.assetId))
  const reviewableAssets = rawAssets.filter((asset) => isInvestableAsset(asset) && tradedIds.has(asset.id))
  const heldIds = new Set(state.valued
    .filter((position) => Math.abs(position.quantity) > 1e-9 || position.value > 0)
    .map((position) => position.assetId))
  const scopes = filterActiveStrategyScopes(performanceScopes(reviewableAssets), reviewableAssets, heldIds)
    .filter((scope) => scope.key === 'all' || strategyScopeName(scope.key))
  const requestedScope = resolvePerformanceScope(scopes, scopeKey)
  const scope = forGroupReview && requestedScope.key === 'all'
    ? scopes.find((item) => strategyScopeName(item.key) && strategyScopeName(item.key) !== UNASSIGNED_STRATEGY)
      ?? scopes.find((item) => strategyScopeName(item.key))
      ?? requestedScope
    : requestedScope
  const scopeOptions = scopes.map(({ key, label }) => ({ key, label: strategyScopeName(key) ?? label }))
  const now = new Date()
  const inputs = await loadTradingDayInputs(state, now)
  if (scope.key === 'all') {
    const series = tradingDayPortfolio(inputs)
    return {
      scope, scopes: scopeOptions, series, activeTradingDay: latestTradingDayReturn(series)?.date,
      groups: [] as GroupSeries[], assets: [] as { id: string; name: string; symbol: string; series: AssetPerformancePoint[] }[],
    }
  }
  const selected = forGroupReview
    ? reviewableAssets.filter((asset) => heldIds.has(asset.id))
    : assetsForPerformanceScope(reviewableAssets, scope, heldIds)
  const selectedIds = new Set(selected.map((asset) => asset.id))
  const transactionsByAsset = new Map<string, LedgerTx[]>()
  for (const tx of inputs.ledger) {
    if (!selectedIds.has(tx.assetId)) continue
    const transactions = transactionsByAsset.get(tx.assetId) ?? []
    transactions.push(tx)
    transactionsByAsset.set(tx.assetId, transactions)
  }
  const assetSeries = selected.map((asset) => {
    const points: AssetNavPoint[] = inputs.navPoints(asset.symbol)
    return {
      asset,
      points: buildAssetPerformanceSeries({
        asset: { id: asset.id, symbol: asset.symbol, name: asset.name, cls: asset.cls, manual: asset.manual, currency: asset.currency },
        transactions: transactionsByAsset.get(asset.id) ?? [],
        prices: points,
        to: now,
        currencyRate: (date) => inputs.rateAt(asset.currency, date),
        basis: 'market',
      }),
    }
  })
  const membersByGroup = new Map<string, typeof assetSeries>()
  for (const item of assetSeries) {
    const key = `strategy:${strategyName(item.asset.strategyGroup)}`
    const members = membersByGroup.get(key) ?? []
    members.push(item)
    membersByGroup.set(key, members)
  }
  const groupSeries = (members: typeof assetSeries) => combineAssetPerformanceSeries(members.map(({ asset, points }) => ({ cls: asset.cls, points })))
  const groups: GroupSeries[] = forGroupReview
    ? scopeOptions.filter(({ key }) => key !== 'all').map(({ key, label }) => ({ key, label, series: groupSeries(membersByGroup.get(key) ?? []) }))
    : []
  const members = membersByGroup.get(scope.key) ?? []
  const series = forGroupReview ? groups.find(({ key }) => key === scope.key)?.series ?? [] : groupSeries(members)
  const activeTradingDay = latestTradingDayReturn(series)?.date
  return {
    scope,
    scopes: scopeOptions,
    series,
    groups,
    activeTradingDay,
    assets: members.map((item) => ({
      id: item.asset.id,
      name: item.asset.name,
      symbol: item.asset.symbol,
      series: item.points,
    })),
  }
}
