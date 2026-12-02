import type { AssetClass } from './types'
import type { AssetPerformancePoint } from './asset-performance'
import { combineAssetPerformanceSeries } from './group-performance'
import { roundMoney } from './ledger'
import { performanceBetween } from './period-performance'
import { strategyName } from './strategy-allocation'

/** 周期复盘热力图的一格：面积用期初/期末市值，颜色用分组 TWR。 */
export interface ReviewGroupHeatmapTile {
  name: string
  value: number
  weight: number
  pnl: number | null
  pct: number | null
  partial: boolean
  estimated: boolean
  simulated: boolean
}

/**
 * 把复盘区间里已经回放好的资产序列按当前组合归并。
 * 收益率走分组收益历史同一条 `combineAssetPerformanceSeries` + `performanceBetween`，不另写公式。
 * 面积取期初与期末市值的较大值，使区间内清仓的组合仍占一块面积。
 */
export function reviewGroupHeatmap(
  assets: { cls: AssetClass; strategyGroup?: string | null; series: AssetPerformancePoint[] }[],
  startDate: string,
  endDate: string,
): ReviewGroupHeatmapTile[] {
  const members = new Map<string, { cls: AssetClass; points: AssetPerformancePoint[] }[]>()
  for (const asset of assets) {
    const name = strategyName(asset.strategyGroup)
    const list = members.get(name) ?? []
    list.push({ cls: asset.cls, points: asset.series })
    members.set(name, list)
  }
  const tiles = [...members].flatMap(([name, group]) => {
    const result = performanceBetween(combineAssetPerformanceSeries(group), startDate, endDate)
    const value = roundMoney(Math.max(result.baseNetWorth ?? 0, result.endNetWorth ?? 0))
    // 期内完全清仓时，零面积的组合仍可有需要展示的区间盈亏。
    if (!(value > 0) && Math.abs(result.amount ?? 0) < 0.005) return []
    const status = result.curve.at(-1)?.valuationStatus
    return [{
      name,
      value,
      weight: 0,
      pnl: result.amount,
      pct: result.pct,
      partial: status === 'PARTIAL' || status === 'NO_UPDATE',
      estimated: status === 'LIVE',
      simulated: false,
    }]
  }).sort((a, b) => b.value - a.value || a.name.localeCompare(b.name, 'zh-CN'))
  const total = tiles.reduce((sum, tile) => sum + tile.value, 0)
  for (const tile of tiles) tile.weight = total > 0 ? tile.value / total : 0
  return tiles
}
