import { describe, expect, it } from 'vitest'
import {
  ASSET_HISTORY_DETAIL_DAYS,
  assetHistoryDetailDefaultRange,
  performanceBetween,
  performancePresetRange,
  periodPerformance,
  upsertPerformancePoint,
} from '@/lib/engine/period-performance'

describe('阶段收益', () => {
  it('实时估值按实际交易日合并，不强制改成请求当天', () => {
    const merged = upsertPerformancePoint([
      { date: '2026-08-14', netWorth: 100, contributions: 100 },
    ], {
      date: '2026-08-17',
      netWorth: 110,
      contributions: 100,
      valuationStatus: 'SETTLED',
    })

    expect(merged.map((point) => point.date)).toEqual(['2026-08-14', '2026-08-17'])
    expect(performanceBetween(merged, '2026-08-01', '2026-08-18').curve.at(-1)).toMatchObject({
      date: '2026-08-17',
      dailyAmount: 10,
    })
  })

  it('上海时区月初使用上月最后一日，而不是再向前错一天', () => {
    const series = [
      { date: '2026-07-30', netWorth: 323796, contributions: 357544 },
      { date: '2026-07-31', netWorth: 325506, contributions: 357544 },
      { date: '2026-08-03', netWorth: 324800, contributions: 357544 },
    ]
    const augustStartInShanghai = new Date('2026-07-31T16:00:00Z')
    const result = periodPerformance(series, augustStartInShanghai, '本月')

    expect(result.basisDate).toBe('2026-07-31')
    expect(result.amount).toBe(-706)
  })

  it('扣除周期内净投入', () => {
    const result = periodPerformance([
      { date: '2026-07-31', netWorth: 100, contributions: 80 },
      { date: '2026-08-03', netWorth: 130, contributions: 100 },
    ], new Date('2026-07-31T16:00:00Z'), '本月')

    expect(result.amount).toBe(10)
    expect(result.pct).toBeCloseTo(0.1)
  })

  it('任意结束日期只计算区间内收益，并按每日资金流链式计算 TWR', () => {
    const result = performanceBetween([
      { date: '2026-07-31', netWorth: 100, contributions: 100 },
      { date: '2026-08-01', netWorth: 110, contributions: 100 },
      { date: '2026-08-02', netWorth: 220, contributions: 200 },
      { date: '2026-08-03', netWorth: 1000, contributions: 200 },
    ], '2026-08-01', '2026-08-02', '自定义')

    expect(result.basisDate).toBe('2026-07-31')
    expect(result.endDate).toBe('2026-08-02')
    expect(result.amount).toBe(20)
    expect(result.netFlow).toBe(100)
    expect(result.pct).toBeCloseTo(0.2)
    expect(result.curve.map((point) => point.amount)).toEqual([0, 10, 20])
    expect(result.curve.map((point) => point.dailyAmount)).toEqual([null, 10, 10])
    expect(result.curve[1].dailyPct).toBeCloseTo(0.1)
    expect(result.curve[2].dailyPct).toBeCloseTo(10 / 110)
    expect(result.curve.at(-1)?.pct).toBeCloseTo(0.2)
  })

  it('自然周期支持本周、本月、今年和滚动时间段', () => {
    const now = new Date('2026-08-05T04:00:00Z')

    expect(performancePresetRange('THIS_WEEK', now).startDate).toBe('2026-08-03')
    expect(performancePresetRange('THIS_MONTH', now).startDate).toBe('2026-08-01')
    expect(performancePresetRange('THIS_YEAR', now).startDate).toBe('2026-01-01')
    expect(performancePresetRange('LAST_7_DAYS', now).startDate).toBe('2026-07-30')
    expect(performancePresetRange('LAST_30_DAYS', now).startDate).toBe('2026-07-07')
    expect(performancePresetRange('LAST_YEAR', now).startDate).toBe('2025-08-05')
    expect(performancePresetRange('ALL', now, '2024-01-02').startDate).toBe('2024-01-02')
  })

  it('资产收益明细默认取近30日，历史更短时展示全部可用日', () => {
    const today = '2026-12-01'
    const long = assetHistoryDetailDefaultRange('2024-01-02', today, today)
    expect(long).toEqual({ label: '近30日', startDate: '2026-11-02', endDate: today })
    const span = Math.round((Date.parse(`${long.endDate}T00:00:00Z`) - Date.parse(`${long.startDate}T00:00:00Z`)) / 86400000) + 1
    expect(span).toBe(ASSET_HISTORY_DETAIL_DAYS)

    const short = assetHistoryDetailDefaultRange('2026-11-20', today, today)
    expect(short).toEqual({ label: '近30日', startDate: '2026-11-20', endDate: today })
    expect(assetHistoryDetailDefaultRange('', '', today).endDate).toBe(today)
  })

  it('无快照的日期范围不沿用范围外旧数据', () => {
    const result = performanceBetween([
      { date: '2026-07-31', netWorth: 100, contributions: 100 },
    ], '2026-08-01', '2026-08-02')

    expect(result.endDate).toBeNull()
    expect(result.amount).toBeNull()
  })

  it('休市快照保留余额但不产生零收益观察，下一交易日承接累计收益', () => {
    const series = [
      { date: '2026-07-31', netWorth: 100, contributions: 100, valuationStatus: 'SETTLED' as const },
      { date: '2026-08-01', netWorth: 100, contributions: 100, valuationStatus: 'CLOSED' as const },
      { date: '2026-08-02', netWorth: 100, contributions: 100, valuationStatus: 'CLOSED' as const },
      { date: '2026-08-03', netWorth: 110, contributions: 100, valuationStatus: 'SETTLED' as const },
    ]

    const weekend = performanceBetween(series, '2026-08-01', '2026-08-02')
    expect(weekend.amount).toBeNull()
    expect(weekend.pct).toBeNull()
    expect(weekend.curve.slice(1).map((point) => point.dailyAmount)).toEqual([null, null])

    const throughMonday = performanceBetween(series, '2026-08-01', '2026-08-03')
    expect(throughMonday.amount).toBe(10)
    expect(throughMonday.pct).toBeCloseTo(0.1)
    expect(throughMonday.curve.map((point) => point.dailyPct)).toEqual([null, null, null, 0.1])
  })

  it('部分估值仍给出临时收益并保留覆盖率', () => {
    const result = performanceBetween([
      { date: '2026-08-03', netWorth: 100, contributions: 100, valuationStatus: 'SETTLED' as const, valuationCoverage: 1 },
      { date: '2026-08-04', netWorth: 105, contributions: 100, valuationStatus: 'PARTIAL' as const, valuationCoverage: 0.75 },
    ], '2026-08-04', '2026-08-04')

    expect(result.amount).toBe(5)
    expect(result.curve.at(-1)?.valuationStatus).toBe('PARTIAL')
    expect(result.curve.at(-1)?.valuationCoverage).toBe(0.75)
  })

  it('月底遇到估值缺口时将差额计入下一个观察日，独立月份与全年采用同一日收益', () => {
    const series = [
      { date: '2026-11-27', netWorth: 100, contributions: 100, valuationStatus: 'SETTLED' as const },
      { date: '2026-11-30', netWorth: 155, contributions: 150, valuationStatus: 'NO_UPDATE' as const },
      { date: '2026-12-01', netWorth: 160, contributions: 150, valuationStatus: 'SETTLED' as const },
    ]
    const november = performanceBetween(series, '2026-11-30', '2026-11-30')
    const december = performanceBetween(series, '2026-12-01', '2026-12-01')
    const both = performanceBetween(series, '2026-11-30', '2026-12-01')
    expect(november).toMatchObject({ amount: null, endNetWorth: 150 })
    expect(december).toMatchObject({ amount: 10, baseNetWorth: 150, endNetWorth: 160, netFlow: 0 })
    expect(december.pct).toBeCloseTo(10 / 150)
    expect(both.curve.map(({ dailyAmount }) => dailyAmount)).toEqual([null, null, 10])
    expect(both.amount).toBe(10)
  })
})

describe('资金加权收益率（Modified Dietz）', () => {
  it('无外部资金流时与时间加权收益率一致', () => {
    const result = performanceBetween([
      { date: '2026-07-31', netWorth: 100, contributions: 100 },
      { date: '2026-08-01', netWorth: 110, contributions: 100 },
      { date: '2026-08-02', netWorth: 99, contributions: 100 },
      { date: '2026-08-03', netWorth: 108.9, contributions: 100 },
    ], '2026-08-01', '2026-08-03')

    for (const point of result.curve) {
      expect(point.mwrPct).toBeCloseTo(point.pct!, 12)
    }
    expect(result.curve.at(-1)?.mwrPct).toBeCloseTo(0.089)
  })

  it('区间中途一笔入金按停留天数加权，与手工区间 Modified Dietz 一致', () => {
    const result = performanceBetween([
      { date: '2026-07-31', netWorth: 100, contributions: 100 },
      { date: '2026-08-01', netWorth: 110, contributions: 100 },
      { date: '2026-08-02', netWorth: 220, contributions: 200 },
    ], '2026-08-01', '2026-08-02')

    // 08-01 (T=1): G = 10, D = 100 → 0.1
    // 08-02 (T=2): G = 20, F2 = 100 在第 1.5 天入账，停留 0.5/2 = 0.25，D = 100 + 25 = 125 → 20/125 = 0.16
    expect(result.curve[1].mwrPct).toBeCloseTo(0.1)
    expect(result.curve[2].mwrPct).toBeCloseTo(20 / 125)
    // TWR 不受资金流时间影响：1.1 × (1 + 10/110) − 1 = 0.2
    expect(result.curve[2].pct).toBeCloseTo(0.2)
    expect(result.curve[2].mwrPct!).toBeLessThan(result.curve[2].pct!)
  })

  it('同样的收益，入金越早资金加权收益率越低（权重效应方向）', () => {
    // 期初入金：100 + 100 入金 → 赚 10
    const early = performanceBetween([
      { date: '2026-07-31', netWorth: 100, contributions: 100 },
      { date: '2026-08-01', netWorth: 200, contributions: 200 },
      { date: '2026-08-02', netWorth: 210, contributions: 200 },
    ], '2026-08-01', '2026-08-02')
    // 期末入金：100 → 赚 10 → +100 入金
    const late = performanceBetween([
      { date: '2026-07-31', netWorth: 100, contributions: 100 },
      { date: '2026-08-01', netWorth: 110, contributions: 100 },
      { date: '2026-08-02', netWorth: 210, contributions: 200 },
    ], '2026-08-01', '2026-08-02')

    expect(early.amount).toBe(10)
    expect(late.amount).toBe(10)
    // early (T=2): F1=100 停留 1.5/2 = 0.75 → D = 175 → 10 / 175
    expect(early.curve.at(-1)?.mwrPct).toBeCloseTo(10 / 175)
    // late (T=2): F2=100 停留 0.5/2 = 0.25 → D = 125 → 10 / 125
    expect(late.curve.at(-1)?.mwrPct).toBeCloseTo(10 / 125)
    expect(early.curve.at(-1)!.mwrPct!).toBeLessThan(late.curve.at(-1)!.mwrPct!)
  })

  it('首日零资产时从首次正资本锚定，不被前导空日稀释分母', () => {
    const result = performanceBetween([
      { date: '2026-07-31', netWorth: 0, contributions: 0, valuationStatus: 'NO_UPDATE' },
      { date: '2026-08-01', netWorth: 100, contributions: 100, valuationStatus: 'SETTLED' },
      { date: '2026-08-02', netWorth: 110, contributions: 100, valuationStatus: 'SETTLED' },
    ], '2026-07-31', '2026-08-02')

    expect(result.curve[1].mwrPct).toBeCloseTo(0)
    expect(result.curve[2].mwrPct).toBeCloseTo(0.1)
  })

  it('分母非正当日记空，不影响时间加权，也不污染后续正常日期', () => {
    const result = performanceBetween([
      { date: '2026-07-31', netWorth: 100, contributions: 100 },
      { date: '2026-08-01', netWorth: 90, contributions: -900 },
    ], '2026-08-01', '2026-08-01')

    // 分母 = 100 + (−1000) × 0.5 = −400 ≤ 0 → 当日 Dietz 记空
    expect(result.curve.at(-1)?.mwrPct).toBeNull()
    // TWR 仍按 V_{d-1} 计算：(90 − 100 + 1000) / 100 = 9.9
    expect(result.curve.at(-1)?.dailyPct).toBeCloseTo(9.9)
    expect(result.curve.at(-1)?.pct).toBeCloseTo(9.9)
  })

  it('早期极小资本出现负净值或单日超跌不会通过连乘翻负并污染后续曲线', () => {
    const result = performanceBetween([
      { date: '2021-08-02', netWorth: 109.45, contributions: 109.45, valuationStatus: 'SETTLED' },
      { date: '2021-08-03', netWorth: -174.77, contributions: 109.45, valuationStatus: 'SETTLED' },
      { date: '2021-08-04', netWorth: 296.35, contributions: 109.45, valuationStatus: 'SETTLED' },
      { date: '2025-06-04', netWorth: 100296.35, contributions: 100109.45, valuationStatus: 'SETTLED' },
      { date: '2026-06-04', netWorth: 90296.35, contributions: 100109.45, valuationStatus: 'SETTLED' },
    ], '2021-08-02', '2026-06-04')

    // 2021-08-03 净值为负，当日 mwrPct 记空，且 TWR 因负资本失效
    expect(result.twrStatus).toBe('INVALID_CAPITAL')
    expect(result.curve[1].mwrPct).toBeNull()
    // 后期 10 万资金入场后亏损 1 万，区间资金加权收益率应落在合理负区间（不会翻负放大成 -300%）
    const endMwr = result.curve.at(-1)?.mwrPct
    expect(endMwr).not.toBeNull()
    expect(endMwr!).toBeGreaterThan(-1)
    expect(endMwr!).toBeLessThan(0)
  })

  it('休市与仅资金流日不产生新收益，下一观察日按累计收益与时间加权分母计算', () => {
    const result = performanceBetween([
      { date: '2026-07-31', netWorth: 100, contributions: 100, valuationStatus: 'SETTLED' as const },
      { date: '2026-08-01', netWorth: 150, contributions: 150, valuationStatus: 'FLOW_ONLY' as const },
      { date: '2026-08-02', netWorth: 165, contributions: 150, valuationStatus: 'SETTLED' as const },
    ], '2026-08-01', '2026-08-02')

    expect(result.curve[1].dailyPct).toBeNull()
    expect(result.curve[1].mwrPct).toBe(0)
    // 08-02 (T=2): G = 15, F1=50 停留 1.5/2 = 0.75 → D = 100 + 37.5 = 137.5 → 15 / 137.5
    expect(result.curve[2].mwrPct).toBeCloseTo(15 / 137.5)
  })
})
