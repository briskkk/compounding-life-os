import { describe, expect, it } from 'vitest'
import { analyzeTradingBehavior, type BehaviorPricePoint } from '@/lib/engine/behavior-audit'

describe('深度投资行为体检引擎', () => {
  const series: BehaviorPricePoint[] = Array.from({ length: 30 }, (_, i) => ({
    date: new Date(Date.UTC(2026, 0, 1 + i * 5)).toISOString().slice(0, 10),
    close: 100 + i * 2,
  }))
  const priceMap = new Map([['a1', series]])

  it('准确计算高位买入、卖出后30/90日卖飞机会成本与处置效应', () => {
    const res = analyzeTradingBehavior(
      [
        {
          id: 'b1',
          assetId: 'a1',
          assetName: '测试ETF',
          symbol: '510300',
          cls: 'ETF',
          type: 'BUY',
          amount: 10_000,
          fee: 5,
          price: 150,
          occurredAt: '2026-04-20',
          internal: false,
        },
        {
          id: 's1',
          assetId: 'a1',
          assetName: '测试ETF',
          symbol: '510300',
          cls: 'ETF',
          type: 'SELL',
          amount: 5_000,
          fee: 3,
          price: 120,
          occurredAt: '2026-02-20',
          internal: false,
        },
      ],
      priceMap,
      [
        {
          assetId: 'a1',
          assetName: '盈利ETF',
          symbol: '510300',
          earliestBuyDate: '2026-04-01',
          unrealized: 2_000,
          unrealizedPct: 0.2,
          value: 12_000,
        },
        {
          assetId: 'a2',
          assetName: '亏损基金',
          symbol: '110022',
          earliestBuyDate: '2025-01-01',
          unrealized: -3_000,
          unrealizedPct: -0.25,
          value: 9_000,
        },
      ],
      '2026-06-01',
    )
    expect(res.analyzedBuys).toBe(1)
    expect(res.buyZones.find((z) => z.zone === 'HIGH')?.count).toBe(1)
    expect(res.analyzedSells).toBe(1)
    expect(res.missedGainsTop).toHaveLength(1)
    expect(res.netSellImpact90Cny).toBeLessThan(0)
    expect(res.disposition.verdict).toBe('HOLD_LOSERS')
    expect(res.activity.totalActiveTrades).toBe(2)
    expect(res.activity.totalFees).toBe(8)
  })
})
