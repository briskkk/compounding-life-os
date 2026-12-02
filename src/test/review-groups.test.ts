import { describe, expect, it } from 'vitest'
import type { AssetPerformancePoint } from '@/lib/engine/asset-performance'
import { combineAssetPerformanceSeries } from '@/lib/engine/group-performance'
import { performanceBetween } from '@/lib/engine/period-performance'
import { reviewGroupHeatmap } from '@/lib/engine/review-groups'
import type { ValuationStatus } from '@/lib/engine/valuation-status'

function point(date: string, netWorth: number, contributions: number, status: ValuationStatus = 'SETTLED'): AssetPerformancePoint {
  return {
    date,
    netWorth,
    contributions,
    quantity: 1,
    nav: netWorth,
    valuationStatus: status,
    valuationCoverage: status === 'SETTLED' || status === 'LIVE' ? 1 : 0,
    latestValuationDate: date,
    valuationGaps: [],
  }
}

describe('周期复盘分组热力图', () => {
  it('按当前组合归并，收益率与分组绩效函数一致，零市值组合不占面积', () => {
    const growth = [
      point('2026-07-31', 100, 100),
      point('2026-08-01', 110, 100),
      point('2026-08-02', 121, 100),
    ]
    const value = [
      point('2026-07-31', 50, 50),
      point('2026-08-01', 40, 50),
      point('2026-08-02', 40, 50),
    ]
    const flat = [
      point('2026-07-31', 0, 0),
      point('2026-08-02', 0, 0),
    ]
    const tiles = reviewGroupHeatmap([
      { cls: 'STOCK', strategyGroup: '成长', series: growth },
      { cls: 'FUND', strategyGroup: '价值', series: value },
      { cls: 'STOCK', strategyGroup: '空仓', series: flat },
      { cls: 'ETF', strategyGroup: null, series: growth },
    ], '2026-08-01', '2026-08-02')

    const growthResult = performanceBetween(
      combineAssetPerformanceSeries([{ cls: 'STOCK', points: growth }]),
      '2026-08-01',
      '2026-08-02',
    )
    const valueResult = performanceBetween(
      combineAssetPerformanceSeries([{ cls: 'FUND', points: value }]),
      '2026-08-01',
      '2026-08-02',
    )
    expect(tiles.map((tile) => tile.name)).toEqual(['成长', '未分组', '价值'])
    expect(tiles.find((tile) => tile.name === '空仓')).toBeUndefined()
    expect(tiles.find((tile) => tile.name === '成长')).toMatchObject({
      pnl: growthResult.amount,
      pct: growthResult.pct,
      value: 121,
    })
    expect(growthResult.amount).toBe(21)
    expect(growthResult.pct).toBeCloseTo(0.21)
    expect(tiles.find((tile) => tile.name === '价值')).toMatchObject({
      pnl: valueResult.amount,
      pct: valueResult.pct,
      value: 50,
    })
    expect(tiles.reduce((sum, tile) => sum + tile.weight, 0)).toBeCloseTo(1)
  })

  it('期末缺少新估值时标为部分覆盖，实时估算沿用热力图的估算标记', () => {
    const tiles = reviewGroupHeatmap([
      {
        cls: 'FUND',
        strategyGroup: '待净值',
        series: [
          point('2026-08-01', 100, 100),
          point('2026-08-02', 100, 100, 'NO_UPDATE'),
        ],
      },
      {
        cls: 'ETF',
        strategyGroup: '盘中',
        series: [
          point('2026-08-01', 80, 80),
          point('2026-08-02', 84, 80, 'LIVE'),
        ],
      },
    ], '2026-08-02', '2026-08-02')

    expect(tiles.find((tile) => tile.name === '待净值')).toMatchObject({ partial: true, estimated: false })
    expect(tiles.find((tile) => tile.name === '盘中')).toMatchObject({ partial: false, estimated: true, simulated: false })
  })

  it('区间两端无仓位时仍保留期内已实现的组合盈亏，面积为零', () => {
    const groups = reviewGroupHeatmap([{
      cls: 'STOCK',
      strategyGroup: '期内清仓',
      series: [
        point('2026-07-31', 0, 0),
        point('2026-08-01', 100, 100),
        point('2026-08-02', 0, -20),
      ],
    }], '2026-08-01', '2026-08-02')
    expect(groups).toEqual([expect.objectContaining({ name: '期内清仓', value: 0, weight: 0, pnl: 20 })])
  })
})
