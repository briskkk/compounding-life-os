import { describe, expect, it } from 'vitest'
import { summarizeStrategyDay, type StrategyDayHolding } from '@/lib/engine/strategy-groups'
import { summarizeWatchGroups, type WatchHolding } from '@/lib/engine/watch-holdings'

function position(id: string, value: number, pnl: number | null, status: StrategyDayHolding['status'] = 'market'): StrategyDayHolding {
  return { id, symbol: id, name: id, value, pnl, pct: null, status, closed: value === 0 }
}

describe('看盘分组当日贡献', () => {
  it('按持仓贡献加总并单列组合差额', () => {
    const result = summarizeStrategyDay([
      { group: '股票', holding: position('a', 100, 12), baseline: 88 },
      { group: '股票', holding: position('b', 200, -2), baseline: 202 },
      { holding: position('cash', 100, 0, 'cash'), baseline: 100 },
    ], 11.52)
    expect(result.groups[0]).toMatchObject({ name: '股票', value: 300, weight: 0.75, pnl: 10 })
    expect(result.groups[0].pct).toBeCloseTo(10 / 290)
    expect(result.unallocatedPnl).toBe(1.52)
  })

  it('保留亏损和清仓贡献，休市不标作缺行情', () => {
    const result = summarizeStrategyDay([
      { group: '海外', holding: position('sold', 0, -10), baseline: 10 },
      { group: '海外', holding: position('closed', 150, null, 'market-closed'), baseline: null },
    ], -10)
    expect(result.groups[0]).toMatchObject({ name: '海外', partial: false, pnl: -10 })
    expect(result.groups[0].holdings[0]).toMatchObject({ id: 'sold', closed: true })
  })

  it('保留估算、模拟及待净值的证据状态', () => {
    const result = summarizeStrategyDay([
      { holding: position('estimate', 100, 2, 'estimate'), baseline: 98 },
      { holding: position('simulated', 80, 1, 'simulated'), baseline: 79 },
      { holding: position('waiting', 180, null, 'waiting-nav'), baseline: null },
    ], 3)
    expect(result.groups[0]).toMatchObject({ partial: true, estimated: true, simulated: true, pnl: 3 })
  })

  it('成交净值日当天的待确认申购只保留行内标记，跨过净值日才使分组呈部分覆盖', () => {
    const sameDay = summarizeStrategyDay([
      { group: '海外卫星', holding: { ...position('016701', 7757.34, -108.19, 'nav'), pendingPurchase: true }, baseline: 7865.53 },
      { group: '海外卫星', holding: position('USSMH', 13884.58, -381.42, 'market'), baseline: 14266 },
    ], -489.61)
    expect(sameDay.groups[0]).toMatchObject({ name: '海外卫星', partial: false, pnl: -489.61 })
    expect(sameDay.groups[0].holdings.find((item) => item.id === '016701')).toMatchObject({
      status: 'nav',
      pendingPurchase: true,
    })

    const nextDay = summarizeStrategyDay([
      { group: '海外卫星', holding: { ...position('016701', 7757.34, -108.19, 'nav'), pendingPurchase: true, pendingReturnGap: true }, baseline: 7865.53 },
      { group: '海外卫星', holding: position('USSMH', 13884.58, -381.42, 'market'), baseline: 14266 },
    ], -489.61)
    expect(nextDay.groups[0]).toMatchObject({ name: '海外卫星', partial: true, pnl: -489.61 })

    const watchHolding: WatchHolding = {
      assetId: 'fund-1',
      symbol: '016701',
      quoteSymbol: '016701',
      strategyGroup: '海外卫星',
      name: '银华海外数字经济',
      cls: 'FUND',
      currency: 'CNY',
      qty: 1000,
      reportQty: 1000,
      reportPrice: 1,
      reportPrevious: 1.01,
      reportRate: 1,
      reportPnl: -10,
      reportPnlBasis: 1010,
      reportQuoteStatus: 'nav',
      rateToCny: 1,
      prevClose: 1.01,
      price: 1,
      tradingDate: '2026-12-14',
      source: 'EASTMONEY-FUND',
      fallbackValueCny: 1000,
      priceSource: 'MARKET',
      hasPendingPurchase: true,
    }
    const summarizedSameDay = summarizeWatchGroups([watchHolding], [], -10, undefined, true)
    expect(summarizedSameDay.groups[0]).toMatchObject({ name: '海外卫星', partial: false })
    expect(summarizedSameDay.groups[0].holdings[0]).toMatchObject({ status: 'nav', pendingPurchase: true })

    const summarizedNextDay = summarizeWatchGroups([{ ...watchHolding, hasPendingReturnGap: true }], [], -10, undefined, true)
    expect(summarizedNextDay.groups[0]).toMatchObject({ name: '海外卫星', partial: true })
    expect(summarizedNextDay.groups[0].holdings[0]).toMatchObject({ status: 'nav', pendingPurchase: true, pendingReturnGap: true })
  })

  it('组合没有当日可计算收益时，余额保留，组收益和差额留空', () => {
    const result = summarizeStrategyDay([{ holding: position('cash', 100, 0, 'cash'), baseline: 100 }], null)
    expect(result.groups[0]).toMatchObject({ pnl: null, pct: null, value: 100 })
    expect(result.unallocatedPnl).toBeNull()
  })

  it('停牌场内 ETF 保留未开盘/停牌状态并使分组呈部分覆盖', () => {
    const suspendedHolding: WatchHolding = {
      assetId: 'etf-1',
      symbol: '159501',
      quoteSymbol: '159501',
      strategyGroup: '海外宽基',
      name: '纳指ETF嘉实',
      cls: 'ETF',
      currency: 'CNY',
      qty: 2400,
      reportQty: 2400,
      reportPrice: null,
      reportPrevious: 1.981,
      reportRate: 1,
      reportPnl: null,
      reportPnlBasis: null,
      reportQuoteStatus: 'suspended',
      rateToCny: 1,
      prevClose: 1.981,
      price: 1.981,
      tradingDate: '2026-12-18',
      source: 'TENCENT',
      fallbackValueCny: 4754.4,
      priceSource: 'MARKET',
    }
    const summarized = summarizeWatchGroups([suspendedHolding], [], 0, undefined, false)
    expect(summarized.groups[0]).toMatchObject({ name: '海外宽基', partial: true })
    expect(summarized.groups[0].holdings[0]).toMatchObject({ status: 'suspended', pnl: null })
  })
})
