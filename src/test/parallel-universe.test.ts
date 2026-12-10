import { describe, expect, it } from 'vitest'
import { simulateParallelUniverse } from '@/lib/engine/parallel-universe'

describe('平行宇宙回测引擎', () => {
  it('同日等额外部现金流下精确计算相对基准的人民币 Alpha', () => {
    const portfolio = [
      { date: '2026-01-01', investable: 100_000, contributions: 100_000 },
      { date: '2026-02-01', investable: 160_000, contributions: 150_000 }, // 外部投入 +50,000
      { date: '2026-03-01', investable: 195_000, contributions: 150_000 },
    ]
    const benchmark = [
      { date: '2026-01-01', close: 100 }, // 买入 1000 份
      { date: '2026-02-01', close: 100 }, // 追加 50,000 -> +500 份 = 1500 份
      { date: '2026-03-01', close: 120 }, // 1500 * 120 = 180,000
    ]
    const res = simulateParallelUniverse(portfolio, benchmark)
    expect(res).not.toBeNull()
    expect(res!.parallelEnd).toBe(180_000)
    expect(res!.actualEnd).toBe(195_000)
    expect(res!.alphaAmount).toBe(15_000)
    expect(res!.netContribution).toBe(50_000)
    expect(res!.actualGain).toBe(45_000)
    expect(res!.parallelGain).toBe(30_000)
  })

  it('无重叠区间时返回 null 而不造假', () => {
    const res = simulateParallelUniverse(
      [{ date: '2026-01-01', investable: 100_000, contributions: 100_000 }],
      [{ date: '2026-06-01', close: 100 }],
    )
    expect(res).toBeNull()
  })
})
