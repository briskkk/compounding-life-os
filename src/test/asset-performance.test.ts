import { describe, expect, it } from 'vitest'
import { buildAssetPerformanceSeries, toAssetNavPoint } from '@/lib/engine/asset-performance'
import type { LedgerTx } from '@/lib/engine/ledger'
import type { AssetInfo } from '@/lib/engine/types'
import { performanceBetween } from '@/lib/engine/period-performance'

const stock: AssetInfo = {
  id: 'asset-1',
  symbol: 'CN:600519',
  name: '测试股票',
  cls: 'STOCK',
  manual: false,
  currency: 'CNY',
}

function tx(partial: Partial<LedgerTx> & Pick<LedgerTx, 'type'>): LedgerTx {
  return {
    accountId: 'account-1',
    assetId: 'asset-1',
    quantity: null,
    price: null,
    amount: 0,
    fee: 0,
    occurredAt: new Date('2025-01-01T12:00:00+08:00'),
    assetClass: 'STOCK',
    ...partial,
  }
}

describe('单资产历史收益', () => {
  it('基金北京时间零点净值不会被 UTC 截到前一天', () => {
    expect(toAssetNavPoint(new Date('2026-08-02T16:00:00Z'), 1.234).date).toBe('2026-08-03')
  })

  it('逐日回放持仓和净值，并把分红计入资产总回报', () => {
    const series = buildAssetPerformanceSeries({
      asset: stock,
      transactions: [
        tx({ type: 'BUY', quantity: 10, price: 10, amount: 100 }),
        tx({ type: 'DIVIDEND', amount: 5, occurredAt: new Date('2025-01-03T12:00:00+08:00') }),
      ],
      prices: [
        { date: '2025-01-01', nav: 10 },
        { date: '2025-01-02', nav: 11 },
        { date: '2025-01-03', nav: 11 },
      ],
      to: new Date('2025-01-03T12:00:00+08:00'),
    })

    expect(series.map((point) => point.date)).toEqual([
      '2024-12-31',
      '2025-01-01',
      '2025-01-02',
      '2025-01-03',
    ])
    expect(series.at(-1)).toMatchObject({ quantity: 10, nav: 11, netWorth: 110, contributions: 95 })

    const result = performanceBetween(series, '2025-01-01', '2025-01-03')
    expect(result.amount).toBe(15)
    expect(result.pct).toBeCloseTo(0.15)
    expect(result.curve.map((point) => point.dailyAmount)).toEqual([null, 0, 10, 5])
    expect(result.curve.at(-1)?.dailyPct).toBeCloseTo(5 / 110)
  })

  it('以估值流水重建华为股票的当日净值和市值', () => {
    const huawei: AssetInfo = {
      ...stock,
      name: '华为股票',
      symbol: 'HUAWEI-ESOP',
      cls: 'HUAWEI_STOCK',
      manual: true,
    }
    const series = buildAssetPerformanceSeries({
      asset: huawei,
      transactions: [
        tx({
          type: 'BUY',
          quantity: 100,
          price: 8,
          amount: 800,
          assetClass: 'HUAWEI_STOCK',
        }),
        tx({
          type: 'VALUATION',
          amount: 900,
          assetClass: 'HUAWEI_STOCK',
          occurredAt: new Date('2025-01-03T12:00:00+08:00'),
        }),
      ],
      prices: [],
      to: new Date('2025-01-03T12:00:00+08:00'),
    })

    expect(series.find((point) => point.date === '2025-01-02')).toMatchObject({
      quantity: 100,
      nav: 8,
      netWorth: 800,
      valuationStatus: 'NO_UPDATE',
    })
    expect(series.at(-1)).toMatchObject({ quantity: 100, nav: 9, netWorth: 900, valuationStatus: 'SETTLED' })
  })

  it('现金利息只计算一次收益', () => {
    const cash: AssetInfo = {
      ...stock,
      symbol: 'CASH-CNY',
      cls: 'CASH',
      manual: true,
    }
    const series = buildAssetPerformanceSeries({
      asset: cash,
      transactions: [
        tx({ type: 'DEPOSIT', amount: 100, assetClass: 'CASH' }),
        tx({
          type: 'INTEREST',
          amount: 5,
          assetClass: 'CASH',
          occurredAt: new Date('2025-01-02T12:00:00+08:00'),
        }),
      ],
      prices: [],
      to: new Date('2025-01-02T12:00:00+08:00'),
    })

    const result = performanceBetween(series, '2025-01-01', '2025-01-02')
    expect(series.at(-1)).toMatchObject({ quantity: 105, netWorth: 105, contributions: 100 })
    expect(series.find((point) => point.date === '2025-01-01')?.valuationStatus).toBe('FLOW_ONLY')
    expect(series.at(-1)?.valuationStatus).toBe('SETTLED')
    expect(result.amount).toBe(5)
    expect(result.curve.at(-1)?.dailyAmount).toBe(5)
  })

  it('份额未知的基金申购金额进入资产序列但不计为收益', () => {
    const fund: AssetInfo = { ...stock, cls: 'FUND', symbol: '110022' }
    const series = buildAssetPerformanceSeries({
      asset: fund,
      transactions: [tx({
        id: 'pending-fund-buy',
        type: 'BUY',
        assetClass: 'FUND',
        amount: 1000,
        navSource: 'PENDING',
        navDate: new Date('2025-01-02T12:00:00+08:00'),
        occurredAt: new Date('2025-01-02T12:00:00+08:00'),
      })],
      prices: [{ date: '2025-01-02', nav: 1 }],
      to: new Date('2025-01-02T12:00:00+08:00'),
    })

    expect(series.at(-1)).toMatchObject({ quantity: 0, netWorth: 1000, contributions: 1000 })
    expect(performanceBetween(series, '2025-01-02', '2025-01-02').amount).toBeNull()
  })

  it('待确认基金申购在成交净值日及之前不把当日标为 PARTIAL，跨过净值日仍未确认才标为 PARTIAL', () => {
    const fund: AssetInfo = { ...stock, cls: 'FUND', symbol: '016701' }
    const series = buildAssetPerformanceSeries({
      asset: fund,
      transactions: [
        tx({
          id: 'held',
          type: 'BUY',
          assetClass: 'FUND',
          quantity: 1000,
          price: 1,
          amount: 1000,
          occurredAt: new Date('2026-12-11T00:00:00Z'),
        }),
        tx({
          id: 'after-hours-pending',
          type: 'BUY',
          assetClass: 'FUND',
          amount: 500,
          navSource: 'PENDING',
          navDate: new Date('2026-12-15T00:00:00+08:00'),
          occurredAt: new Date('2026-12-14T00:00:00Z'),
        }),
      ],
      prices: [
        { date: '2026-12-11', nav: 1.0 },
        { date: '2026-12-14', nav: 0.98 },
        { date: '2026-12-15', nav: 0.99 },
        { date: '2026-12-16', nav: 1.01 },
      ],
      to: new Date('2026-12-16T12:00:00+08:00'),
      basis: 'market',
    })

    const dec14 = series.find((point) => point.date === '2026-12-14')
    const dec15 = series.find((point) => point.date === '2026-12-15')
    const dec16 = series.find((point) => point.date === '2026-12-16')
    expect(dec14).toMatchObject({ netWorth: 1480, contributions: 1500, valuationStatus: 'SETTLED', valuationGaps: [] })
    expect(dec15).toMatchObject({ netWorth: 1490, contributions: 1500, valuationStatus: 'SETTLED', valuationGaps: [] })
    expect(dec16).toMatchObject({ netWorth: 1510, contributions: 1500, valuationStatus: 'PARTIAL' })
    expect(dec16?.valuationGaps).toMatchObject([{ symbol: '016701', reason: 'PENDING' }])
    expect(performanceBetween(series, '2026-12-14', '2026-12-14').curve.at(-1)?.dailyAmount).toBeCloseTo(-20)
  })

  it('同日待确认申购不影响成交净值日收益，仅在下一交易日仍未确认时标为 PARTIAL', () => {
    const fund: AssetInfo = { ...stock, cls: 'FUND', symbol: '006373' }
    const series = buildAssetPerformanceSeries({
      asset: fund,
      transactions: [
        tx({
          id: 'held',
          type: 'BUY',
          assetClass: 'FUND',
          quantity: 1000,
          price: 1,
          amount: 1000,
          occurredAt: new Date('2026-12-11T00:00:00Z'),
        }),
        tx({
          id: 'same-day-pending',
          type: 'BUY',
          assetClass: 'FUND',
          amount: 500,
          navSource: 'PENDING',
          navDate: new Date('2026-12-14T00:00:00+08:00'),
          occurredAt: new Date('2026-12-14T00:00:00Z'),
        }),
      ],
      prices: [
        { date: '2026-12-11', nav: 1.0 },
        { date: '2026-12-14', nav: 0.98 },
        { date: '2026-12-15', nav: 1.02 },
      ],
      to: new Date('2026-12-15T12:00:00+08:00'),
      basis: 'market',
    })

    const dec14 = series.find((point) => point.date === '2026-12-14')
    const dec15 = series.find((point) => point.date === '2026-12-15')
    expect(dec14).toMatchObject({ valuationStatus: 'SETTLED', valuationGaps: [] })
    expect(dec15).toMatchObject({ valuationStatus: 'PARTIAL' })
    expect(dec15?.valuationGaps).toMatchObject([{ symbol: '006373', reason: 'PENDING' }])
  })

  it('外币现金和价格未更新的外币资产仍确认汇率收益', () => {
    const usdCash: AssetInfo = {
      ...stock,
      symbol: 'CASH-USD',
      cls: 'CASH',
      manual: false,
      currency: 'USD',
    }
    const cashSeries = buildAssetPerformanceSeries({
      asset: usdCash,
      transactions: [tx({
        type: 'DEPOSIT',
        amount: 100,
        assetClass: 'CASH',
        occurredAt: new Date('2025-01-01T12:00:00+08:00'),
      })],
      prices: [],
      to: new Date('2025-01-02T12:00:00+08:00'),
      currencyRate: (date) => date.toISOString().slice(0, 10) === '2025-01-02' ? 7.2 : 7,
    })
    const cashResult = performanceBetween(cashSeries, '2025-01-01', '2025-01-02')

    expect(cashSeries.at(-1)?.valuationStatus).toBe('SETTLED')
    expect(cashResult.amount).toBeCloseTo(20)

    const usdStock: AssetInfo = { ...stock, currency: 'USD' }
    const stockSeries = buildAssetPerformanceSeries({
      asset: usdStock,
      transactions: [tx({ type: 'BUY', quantity: 10, price: 10, amount: 100 })],
      prices: [{ date: '2025-01-01', nav: 10 }],
      to: new Date('2025-01-02T12:00:00+08:00'),
      currencyRate: (date) => date.toISOString().slice(0, 10) === '2025-01-02' ? 7.2 : 7,
    })

    expect(stockSeries.at(-1)?.valuationStatus).toBe('PARTIAL')
    expect(performanceBetween(stockSeries, '2025-01-01', '2025-01-02').amount).toBeCloseTo(20)
  })

  it.each(['STOCK', 'ETF', 'FUND', 'GOLD'] as const)('%s 在周末沿用价格时收益为“无观察”', (cls) => {
    const asset: AssetInfo = { ...stock, cls, symbol: `TEST-${cls}` }
    const series = buildAssetPerformanceSeries({
      asset,
      transactions: [tx({
        type: 'BUY',
        quantity: 10,
        price: 10,
        amount: 100,
        assetClass: cls,
        occurredAt: new Date('2026-07-31T12:00:00+08:00'),
      })],
      prices: [
        { date: '2026-07-31', nav: 10 },
        { date: '2026-08-03', nav: 11 },
      ],
      to: new Date('2026-08-03T12:00:00+08:00'),
    })

    expect(series.find((point) => point.date === '2026-08-01')?.valuationStatus).toBe('CLOSED')
    expect(series.find((point) => point.date === '2026-08-02')?.valuationStatus).toBe('CLOSED')
    const result = performanceBetween(series, '2026-08-01', '2026-08-03')
    expect(result.curve.find((point) => point.date === '2026-08-01')?.dailyPct).toBeNull()
    expect(result.curve.find((point) => point.date === '2026-08-02')?.dailyPct).toBeNull()
    expect(result.curve.find((point) => point.date === '2026-08-03')?.dailyAmount).toBe(10)
  })

  it('有克数的黄金按日线重估，不再停在最后一笔手工总市值', () => {
    const gold: AssetInfo = { ...stock, id: 'gold', symbol: 'AU9999', name: '黄金', cls: 'GOLD', manual: true }
    const series = buildAssetPerformanceSeries({
      asset: gold,
      transactions: [
        tx({
          assetId: 'gold',
          assetClass: 'GOLD',
          type: 'BUY',
          quantity: 10,
          price: 100,
          amount: 1000,
          occurredAt: new Date('2026-11-02T10:00:00+08:00'),
        }),
        tx({
          assetId: 'gold',
          assetClass: 'GOLD',
          type: 'VALUATION',
          amount: 1200,
          occurredAt: new Date('2026-11-02T15:00:00+08:00'),
        }),
      ],
      prices: [
        { date: '2026-11-02', nav: 700, source: 'EASTMONEY-KLINE' },
        { date: '2026-11-03', nav: 710, source: 'EASTMONEY-KLINE' },
      ],
      to: new Date('2026-11-03T16:00:00+08:00'),
    })
    expect(series.find((point) => point.date === '2026-11-03')).toMatchObject({
      quantity: 10,
      nav: 710,
      netWorth: 7100,
      latestValuationDate: '2026-11-03',
    })
  })

  it('没有克数的黄金继续沿用手工估值', () => {
    const gold: AssetInfo = { ...stock, id: 'gold', symbol: 'AU9999', name: '黄金', cls: 'GOLD', manual: true }
    const series = buildAssetPerformanceSeries({
      asset: gold,
      transactions: [
        tx({
          assetId: 'gold',
          assetClass: 'GOLD',
          type: 'VALUATION',
          amount: 1200,
          occurredAt: new Date('2026-11-02T15:00:00+08:00'),
        }),
      ],
      prices: [
        { date: '2026-11-02', nav: 700, source: 'EASTMONEY-KLINE' },
        { date: '2026-11-03', nav: 710, source: 'EASTMONEY-KLINE' },
      ],
      to: new Date('2026-11-03T16:00:00+08:00'),
    })
    expect(series.find((point) => point.date === '2026-11-03')?.netWorth).toBe(1200)
  })

  it('交易日有新价格但涨跌恰好为零时保留 0% 收益', () => {
    const series = buildAssetPerformanceSeries({
      asset: stock,
      transactions: [tx({ type: 'BUY', quantity: 10, price: 10, amount: 100 })],
      prices: [
        { date: '2025-01-01', nav: 10 },
        { date: '2025-01-02', nav: 10 },
      ],
      to: new Date('2025-01-02T12:00:00+08:00'),
    })

    const result = performanceBetween(series, '2025-01-02', '2025-01-02')
    expect(series.at(-1)?.valuationStatus).toBe('SETTLED')
    expect(result.curve.at(-1)?.dailyPct).toBe(0)
    expect(result.curve.at(-1)?.dailyAmount).toBe(0)
  })

  it('长期无流水区间复用持仓状态，且不改变拆分前复权份额', () => {
    const series = buildAssetPerformanceSeries({
      asset: stock,
      transactions: [
        tx({ type: 'BUY', quantity: 10, price: 100, amount: 1000 }),
        tx({
          type: 'SHARE_ADJUSTMENT',
          quantity: 70,
          price: 8,
          occurredAt: new Date('2025-04-21T12:00:00+08:00'),
        }),
      ],
      prices: [
        { date: '2025-01-01', nav: 12.5 },
        { date: '2025-04-21', nav: 12.5 },
      ],
      to: new Date('2025-04-22T12:00:00+08:00'),
    })

    expect(series.find((point) => point.date === '2025-02-15')?.quantity).toBe(80)
    expect(series.find((point) => point.date === '2025-04-20')?.quantity).toBe(80)
    expect(series.find((point) => point.date === '2025-04-21')?.quantity).toBe(80)
    expect(series.at(-1)?.netWorth).toBe(1000)
  })
})
