// 持仓页与导出共享同一范围、跨账户合并、筛选及排序口径。
import type { AssetClass } from './types'
import type { ValuedPosition } from './valuation'
import type { PositionQuoteView } from './position-view'
import { isPortfolioAssetClass } from '../asset-classification'
import { mergePositionsByAsset } from './merge'
import { strategyName } from './strategy-allocation'
import { matchesTag } from './groups'
import { parseHoldingSort, sortHoldings } from './holding-sort'
import { livePreviousClose } from './portfolio-day'
import { dailyPnlBaseline, hasDailyPositionActivity } from './daily-trades'

export const POSITION_CLASSES: AssetClass[] = ['STOCK', 'FUND', 'ETF', 'CASH', 'GOLD', 'REAL_ESTATE']

export interface PositionFilters {
  tag?: string
  cls?: string
  sort?: string
  group?: string
  strategyByAsset?: ReadonlyMap<string, string>
}

export function buildPositionTable(
  valued: ValuedPosition[],
  quotes: Map<string, PositionQuoteView>,
  assetTags: Map<string, string[]>,
  sp: PositionFilters = {},
  now = new Date(),
  session?: { date: string | null; byAsset: Map<string, { amount: number; basis: number }> },
) {
  const allRows = valued
    .filter((v) => isPortfolioAssetClass(v.asset.cls) && (hasDailyPositionActivity(v) || v.value > 0))
    .sort((a, b) => b.value - a.value)
  // 同一资产跨账户合并展示
  const mergedRows = mergePositionsByAsset(allRows)
  const activeTag = sp.tag ?? null
  const activeSort = parseHoldingSort(sp.sort)
  const classOrder = POSITION_CLASSES
  const activeClass = classOrder.includes(sp.cls as AssetClass) ? sp.cls as AssetClass : null
  const groupCounts = new Map<string, number>()
  for (const row of mergedRows) {
    const name = strategyName(sp.strategyByAsset?.get(row.assetId))
    groupCounts.set(name, (groupCounts.get(name) ?? 0) + 1)
  }
  const activeGroup = sp.group || null
  // 组合权重（与表格权重列同一分母）先算出来，排序才能按权重重排
  const totalHeld = mergedRows.reduce((sum, position) => sum + position.value, 0)
  const positionRows = mergedRows.map((position) => {
    const quote = quotes.get(position.asset.symbol)
    const previousCloseCny = session ? null : livePreviousClose({
      asset: { symbol: position.asset.symbol, currency: position.asset.currency, cls: position.asset.cls },
      exchangeTradingDate: quote?.tradingDate,
      prevClose: quote?.prevCloseCny,
      now,
    })
    const previousValueCny = previousCloseCny == null ? null : dailyPnlBaseline(position.quantity, previousCloseCny, position.dailyActivity)
    const mark = session?.byAsset.get(position.assetId)
    const basis = session ? mark?.basis : previousValueCny
    const dayPnlCny = session ? mark?.amount ?? null : previousValueCny == null ? null : position.value - previousValueCny
    return {
      position,
      name: position.asset.name,
      valueCny: position.value,
      dayPnlCny,
      dayPnlDate: session?.date ?? null,
      dayPnlPct: basis != null && basis > 0 && dayPnlCny != null
        ? dayPnlCny / basis
        : null,
      unrealizedPnlCny: position.unrealized,
      weight: totalHeld > 0 ? position.value / totalHeld : 0,
    }
  })
  const filteredRows = positionRows.filter((row) => {
    if (activeGroup && strategyName(sp.strategyByAsset?.get(row.position.assetId)) !== activeGroup) return false
    if (activeTag && !matchesTag(assetTags.get(row.position.assetId), activeTag)) return false
    if (activeClass && row.position.asset.cls !== activeClass) return false
    return true
  })
  const rows = sortHoldings(filteredRows, activeSort)

  // 每个资产涉及的账户（合并展示用）
  const accountsByAsset = new Map<string, Set<string>>()
  for (const v of allRows) {
    const set = accountsByAsset.get(v.assetId) ?? new Set<string>()
    set.add(v.accountId)
    accountsByAsset.set(v.assetId, set)
  }

  return { allRows, mergedRows, activeTag, activeSort, activeClass, activeGroup, groupCounts, totalHeld, rows, accountsByAsset }
}

export type PositionTableRow = ReturnType<typeof buildPositionTable>['rows'][number]
