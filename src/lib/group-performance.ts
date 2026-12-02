import { prisma } from './db'
import { scopedDb, type FamilyCtx } from './scoped'
import { loadEngineState, type EngineState } from './queries'
import { isInvestableAsset } from './asset-classification'
import { assetsForPerformanceScope, filterActiveStrategyScopes, performanceScopes, resolvePerformanceScope } from './engine/performance-scope'
import { buildAssetPerformanceSeries, type AssetPerformancePoint } from './engine/asset-performance'
import { combineAssetPerformanceSeries } from './engine/group-performance'
import { performanceBetween, type PerformancePoint } from './engine/period-performance'
import { strategyName, UNASSIGNED_STRATEGY } from './engine/strategy-allocation'
import { strategyScopeName } from './review-workspace'
import type { LedgerTx } from './engine/ledger'
import type { AssetInfo } from './engine/types'
import { latestTradingDayReturn, loadTradingDayInputs, tradingDayPortfolio } from './services/trading-day-performance'

interface GroupSeries {
  key: string
  label: string
  series: PerformancePoint[]
}

type StrategyAsset = AssetInfo & { strategyGroup?: string | null }

function strategyMembership<T extends StrategyAsset>(state: EngineState, assets: T[]) {
  const tradedIds = new Set(state.ledgerTxs.map((tx) => tx.assetId))
  const reviewableAssets = assets.filter((asset) => isInvestableAsset(asset) && tradedIds.has(asset.id))
  const heldIds = new Set(state.valued
    .filter((position) => Math.abs(position.quantity) > 1e-9 || position.value > 0)
    .map((position) => position.assetId))
  return { reviewableAssets, heldIds }
}

function strategySeries(
  selected: StrategyAsset[],
  inputs: Awaited<ReturnType<typeof loadTradingDayInputs>>,
  to: Date,
) {
  const selectedIds = new Set(selected.map((asset) => asset.id))
  const transactionsByAsset = new Map<string, LedgerTx[]>()
  for (const tx of inputs.ledger) {
    if (!selectedIds.has(tx.assetId)) continue
    const transactions = transactionsByAsset.get(tx.assetId) ?? []
    transactions.push(tx)
    transactionsByAsset.set(tx.assetId, transactions)
  }
  const membersByGroup = new Map<string, { asset: StrategyAsset; points: AssetPerformancePoint[] }[]>()
  for (const asset of selected) {
    const points = buildAssetPerformanceSeries({
      asset,
      transactions: transactionsByAsset.get(asset.id) ?? [],
      prices: inputs.navPoints(asset.symbol),
      to,
      currencyRate: (date) => inputs.rateAt(asset.currency, date),
      currencyRateChanged: (date) => inputs.fxChangedAt(asset.currency, date),
      basis: 'market',
    })
    const key = `strategy:${strategyName(asset.strategyGroup)}`
    const members = membersByGroup.get(key) ?? []
    members.push({ asset, points })
    membersByGroup.set(key, members)
  }
  return membersByGroup
}

function groupSeries(members: { asset: StrategyAsset; points: AssetPerformancePoint[] }[]) {
  return combineAssetPerformanceSeries(members.map(({ asset, points }) => ({ cls: asset.cls, points })))
}

export function strategyTradingDayReturns(
  state: EngineState,
  assets: StrategyAsset[],
  inputs: Awaited<ReturnType<typeof loadTradingDayInputs>>,
  now: Date,
  date: string,
  historicalHeldIds?: ReadonlySet<string>,
) {
  const { reviewableAssets, heldIds } = strategyMembership(state, assets)
  const groups = strategySeries(reviewableAssets.filter((asset) => (historicalHeldIds ?? heldIds).has(asset.id)), inputs, now)
  return [...groups].map(([key, members]) => {
    const point = performanceBetween(groupSeries(members), date, date).curve.find((item) => item.date === date)
    return {
      name: strategyScopeName(key) ?? key,
      amount: point?.dailyAmount ?? null,
      pct: point?.dailyPct ?? null,
      partial: point?.valuationStatus === 'PARTIAL' || point?.valuationStatus === 'NO_UPDATE',
    }
  })
}

export async function getGroupPerformance(ctx: FamilyCtx, scopeKey: string | undefined, forGroupReview = false) {
  const db = scopedDb(prisma, ctx)
  const [rawAssets, state] = await Promise.all([db.asset.findMany(), loadEngineState(ctx)])
  const { reviewableAssets, heldIds } = strategyMembership(state, rawAssets)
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
  const membersByGroup = strategySeries(selected, inputs, now)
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
