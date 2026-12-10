import { describe, expect, it } from 'vitest'
import { runStressTest, STRESS_PRESETS } from '@/lib/engine/stress-test'

describe('黑天鹅压力实验室引擎', () => {
  it('按市场/类别正确映射 2022 危机冲击并定位尾部风险与现金安全垫', () => {
    const preset2022 = STRESS_PRESETS[0]
    const res = runStressTest({
      holdings: [
        { assetId: '1', name: '纳指100ETF', symbol: 'QQQM', cls: 'ETF', currency: 'USD', valueCny: 100_000, investable: true },
        { assetId: '2', name: '黄金 Au99.99', symbol: 'AU9999', cls: 'GOLD', currency: 'CNY', valueCny: 50_000, investable: true },
        { assetId: '3', name: '人民币现金', symbol: 'CASH-CNY', cls: 'CASH', currency: 'CNY', valueCny: 120_000, investable: true },
      ],
      liabilities: 50_000,
      cashCny: 120_000,
      monthlyExpense: 15_000,
      shocks: preset2022.shocks,
    })
    expect(res.investableImpact).toBeLessThan(0)
    expect(res.cashRunwayMonths).toBe(8)
    expect(res.topRisks).toHaveLength(1) // 只有纳指下跌，黄金上涨、现金不变
    expect(res.topRisks[0].symbol).toBe('QQQM')
    expect(res.topRisks[0].lossShare).toBe(1)
  })
})
