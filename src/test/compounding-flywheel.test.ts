import { describe, expect, it } from 'vitest'
import {
  computeCompoundingCurve,
  computeFreedomLevels,
  computeLedgerPace,
  computeWealthMilestones,
} from '@/lib/engine/compounding-flywheel'

describe('复利飞轮引擎', () => {
  it('按近 12 个月快照计算账本真实月均净投入', () => {
    const pace = computeLedgerPace([
      { date: '2025-12-01', netWorth: 1_000_000, contributions: 800_000 },
      { date: '2026-06-01', netWorth: 1_200_000, contributions: 950_000 },
      { date: '2026-12-01', netWorth: 1_500_000, contributions: 1_100_000 },
    ])
    expect(pace.monthsCovered).toBe(12)
    expect(pace.totalNetInflow).toBe(300_000)
    expect(pace.monthlyAverage).toBe(25_000)
  })

  it('定位年预期投资收益首次超过年计划投入的复利拐点', () => {
    const traj = computeCompoundingCurve({
      currentCapital: 2_000_000,
      monthlyContribution: 20_000, // 24万/年
      annualReturn: 0.08, // 初始 16万/年 -> 约 3-4 年后突破 24万/年
      horizonYears: 10,
      startYear: 2026,
    })
    expect(traj.crossoverYear).not.toBeNull()
    expect(traj.crossoverYear!).toBeGreaterThanOrEqual(2028)
    expect(traj.crossoverYear!).toBeLessThanOrEqual(2031)
    expect(traj.points.at(-1)!.compoundingGain).toBeGreaterThan(0)
  })

  it('生成 5 级财富自由台阶并准确标记已达成项', () => {
    const levels = computeFreedomLevels({
      currentCapital: 1_500_000,
      targetAmount: 10_000_000,
      annualSpend: 300_000,
      monthlyContribution: 25_000,
      annualReturn: 0.07,
      startYear: 2026,
    })
    expect(levels).toHaveLength(5)
    expect(levels[0].achieved).toBe(true) // 30万
    expect(levels[1].achieved).toBe(true) // 90万
    expect(levels[4].achieved).toBe(false)
    expect(levels[4].estimatedYear).toBeGreaterThan(2026)
  })

  it('提取历史里程碑首次突破日期与相邻耗时天数', () => {
    const ms = computeWealthMilestones([
      { date: '2024-01-01', netWorth: 400_000, contributions: 400_000 },
      { date: '2024-06-01', netWorth: 550_000, contributions: 500_000 },
      { date: '2025-06-01', netWorth: 1_100_000, contributions: 800_000 },
      { date: '2026-06-01', netWorth: 2_100_000, contributions: 1_200_000 },
    ])
    expect(ms.map((m) => m.label)).toEqual(['50 万', '100 万', '200 万', '300 万'])
    expect(ms[1].reachedDate).toBe('2025-06-01')
    expect(ms[1].daysSincePrevious).toBe(365)
    expect(ms[3].reachedDate).toBeNull()
  })
})
