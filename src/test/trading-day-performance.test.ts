import { describe, expect, it } from 'vitest'
import { monthDailyPoints, yearMonthTotals } from '@/lib/engine/returns-calendar'
import { tradingDayKey, tradingDayLedger, tradingMarketClosed } from '@/lib/engine/trading-day'
import { buildTradingDayPriceLookup, previousOpenTradingDay } from '@/lib/services/trading-day-performance'
import { buildAssetPerformanceSeries } from '@/lib/engine/asset-performance'
import { combineAssetPerformanceSeries } from '@/lib/engine/group-performance'
import { performanceBetween } from '@/lib/engine/period-performance'
import { sgeSessionDate } from '@/lib/engine/sge-session'
import type { AssetInfo } from '@/lib/engine/types'
import type { LedgerTx } from '@/lib/engine/ledger'
import { computeWealthSeries, type PriceObservationAtFn } from '@/lib/snapshots'

const cash: AssetInfo = { id: 'cash', name: '现金', symbol: 'CASH-CNY', cls: 'CASH', manual: false, currency: 'CNY' }
const us: AssetInfo = { id: 'us', name: '美股', symbol: 'USAAPL', cls: 'STOCK', manual: false, currency: 'USD' }
const cn: AssetInfo = { id: 'cn', name: 'A 股', symbol: '600519', cls: 'STOCK', manual: false, currency: 'CNY' }
const fund: AssetInfo = { id: 'fund', name: '基金', symbol: '110022', cls: 'FUND', manual: false, currency: 'CNY' }
const gold: AssetInfo = { id: 'gold', name: '黄金', symbol: 'AU9999', cls: 'GOLD', manual: true, currency: 'CNY' }
const now = new Date('2025-02-04T12:00:00+08:00')

function tx(asset: AssetInfo, id: string, type: LedgerTx['type'], occurredAt: string, amount: number, options: Partial<LedgerTx> = {}): LedgerTx {
  return {
    id, accountId: 'account', assetId: asset.id, assetClass: asset.cls, currency: asset.currency,
    type, occurredAt: new Date(occurredAt), amount, quantity: null, price: null, fee: 0, ...options,
  }
}

describe('市场交易日收益', () => {
  it('已录入的同日默认成交与即时结算参与回放，明确的未来交易保持排除', () => {
    const morning = new Date('2026-12-01T09:00:00+08:00')
    const rows = tradingDayLedger([
      tx(cn, 'default-buy', 'BUY', '2026-12-01T10:00:00+08:00', 100),
      tx(cash, 'default-cash', 'WITHDRAW', '2026-12-01T10:00:00+08:00', 100, { settleOfId: 'default-buy', internal: true }),
      tx(cn, 'explicit-future', 'BUY', '2026-12-01T10:30:00+08:00', 100),
      tx(cn, 'next-day', 'BUY', '2026-12-02T10:00:00+08:00', 100),
    ], [cn, cash], morning)
    expect(rows.map(({ id }) => id)).toEqual(['default-buy', 'default-cash'])
  })

  it('上金所普通周五夜盘及周六凌晨都属于周一，现金结算跟随主腿', () => {
    const friday = '2026-11-27T22:00:00+08:00'
    expect(sgeSessionDate(new Date(friday))).toBe('2026-11-30')
    expect(sgeSessionDate(new Date('2026-11-28T02:20:00+08:00'))).toBe('2026-11-30')
    expect(sgeSessionDate(new Date('2026-09-30T21:00:00+08:00'))).toBeNull()
    const rows = tradingDayLedger([
      tx(gold, 'gold-buy', 'BUY', friday, 600),
      tx(cash, 'gold-cash', 'WITHDRAW', friday, 600, { settleOfId: 'gold-buy', internal: true }),
    ], [gold, cash], new Date('2026-11-30T12:00:00+08:00'))
    expect(rows.map(({ occurredAt }) => tradingDayKey(occurredAt.getTime()))).toEqual(['2026-11-30', '2026-11-30'])
  })

  it('使用已发布的美港休市日期，普通工作日仍须核对价格', () => {
    expect(tradingMarketClosed(us, '2026-11-26')).toBe(true)
    expect(tradingMarketClosed(us, '2026-11-27')).toBe(false)
    expect(tradingMarketClosed({ cls: 'STOCK', symbol: 'HK00700' }, '2026-12-25')).toBe(true)
    // 上一开市日自动跳过周末与休市日
    expect(previousOpenTradingDay(us, '2026-11-27')).toBe('2026-11-25')
    expect(previousOpenTradingDay(fund, '2026-12-14')).toBe('2026-12-11')
  })

  it('感恩节按基金产品证据沿用净值，其他基金仍可结算或保留缺口', () => {
    const ccb = { ...fund, id: 'ccb', symbol: '539001' }
    const yinhua = { ...fund, id: 'yinhua', symbol: '016701' }
    const southern = { ...fund, id: 'southern', symbol: '021000' }
    const day = '2026-11-26'
    const assets = [us, ccb, yinhua, southern, fund]
    const ledger = assets.map((asset) => tx(asset, asset.id, 'BUY', '2026-11-25T10:00:00Z', 100, { quantity: 1, price: 100 }))
    const observation: PriceObservationAtFn = (symbol) => ({
      close: 100, valuationDate: symbol === southern.symbol ? day : '2026-11-25', source: 'FIXTURE',
    })

    const [point] = computeWealthSeries(ledger, assets, [], new Date(day), new Date(day),
      () => 100, () => 1, observation, 'market')
    expect(point.valuationStatus).toBe('PARTIAL')
    expect(JSON.parse(point.valuationDetails)).toEqual([
      expect.objectContaining({ symbol: us.symbol, reason: 'MARKET_CLOSED' }),
      expect.objectContaining({ symbol: ccb.symbol, reason: 'MARKET_CLOSED' }),
      expect.objectContaining({ symbol: yinhua.symbol, reason: 'MARKET_CLOSED' }),
      expect.objectContaining({ symbol: fund.symbol, reason: 'PENDING' }),
    ])
    expect(tradingMarketClosed(ccb, '2026-11-25')).toBe(false)
    expect(tradingMarketClosed(ccb, '2026-11-27')).toBe(false)
    expect(tradingMarketClosed(southern, day)).toBe(false)
  })

  it('美国月底周五的凌晨成交、现金腿和收盘一起归在一月，周六入金留在二月', () => {
    const fridayBuy = '2025-02-01T02:00:00+08:00'
    const transactions = [
      tx(cash, 'funding', 'DEPOSIT', '2025-01-30T10:00:00+08:00', 1000),
      tx(us, 'us-open', 'BUY', '2025-01-30T23:00:00+08:00', 200, { quantity: 2, price: 100 }),
      tx(cash, 'us-open-cash', 'WITHDRAW', '2025-01-30T23:00:00+08:00', 200, { settleOfId: 'us-open', internal: true }),
      tx(cn, 'cn-open', 'BUY', '2025-01-30T10:30:00+08:00', 100, { quantity: 1, price: 100 }),
      tx(cash, 'cn-open-cash', 'WITHDRAW', '2025-01-30T10:30:00+08:00', 100, { settleOfId: 'cn-open', internal: true }),
      tx(us, 'us-buy', 'BUY', fridayBuy, 108, { quantity: 1, price: 108, fee: 2 }),
      tx(cash, 'us-buy-cash', 'WITHDRAW', fridayBuy, 110, { settleOfId: 'us-buy', internal: true }),
      tx(cash, 'saturday-funding', 'DEPOSIT', '2025-02-01T08:00:00+08:00', 70),
    ]
    const ledger = tradingDayLedger(transactions, [cash, us, cn], now)
    const observation: PriceObservationAtFn = (symbol, date) => {
      const day = tradingDayKey(date.getTime())
      if (symbol === cn.symbol) return { close: 100, valuationDate: '2025-01-27', source: 'FIXTURE' }
      if (symbol !== us.symbol || day < '2025-01-30') return undefined
      return day < '2025-01-31'
        ? { close: 100, valuationDate: '2025-01-30', source: 'FIXTURE' }
        : { close: 110, valuationDate: '2025-01-31', source: 'FIXTURE' }
    }
    const series = computeWealthSeries(ledger, [cash, us, cn], [], new Date('2025-01-29'), new Date('2025-02-01'),
      (symbol, date) => observation(symbol, date)?.close, () => 1, observation, 'market')
      .map((point) => ({ ...point, date: tradingDayKey(point.date.getTime()), netWorth: point.investable }))
    expect(series.find(({ date }) => date === '2025-01-31')).toMatchObject({ netWorth: 1020, contributions: 1000, valuationStatus: 'SETTLED' })
    expect(series.find(({ date }) => date === '2025-02-01')).toMatchObject({ netWorth: 1090, contributions: 1070, valuationStatus: 'FLOW_ONLY' })
    expect(monthDailyPoints(series, '2025-01').get('2025-01-31')?.dailyAmount).toBe(20)
    expect(monthDailyPoints(series, '2025-02').get('2025-02-01')?.dailyAmount).toBeNull()
    expect(yearMonthTotals(series, 2025)[0]).toMatchObject({ total: 20, hasAmount: true })
    expect(transactions.find(({ id }) => id === 'us-buy')?.occurredAt.toISOString()).toBe('2025-01-31T18:00:00.000Z')
  })

  it('保持美股同场买卖原始顺序，基金按净值归属但赎回现金按到账日归属', () => {
    const transactions = [
      tx(us, 'sell', 'SELL', '2025-02-01T02:00:00+08:00', 100),
      tx(us, 'buy', 'BUY', '2025-01-31T23:00:00+08:00', 90),
      tx(fund, 'fund-sell', 'SELL', '2025-01-24T18:00:00+08:00', 100, { navDate: new Date('2025-01-27T00:00:00+08:00') }),
      tx(cash, 'receivable', 'DEPOSIT', '2025-02-06T10:00:00+08:00', 100, { settleOfId: 'fund-sell', internal: true }),
      tx(fund, 'pending', 'BUY', '2025-01-24T18:00:00+08:00', 100, { navSource: 'PENDING', navDate: new Date('2025-01-27T00:00:00+08:00') }),
    ]
    const ledger = tradingDayLedger(transactions, [cash, us, fund], now)
    const dates = new Map(ledger.map((trade) => [trade.id, tradingDayKey(trade.occurredAt.getTime())]))
    expect(dates).toEqual(new Map([
      ['buy', '2025-01-31'], ['sell', '2025-01-31'], ['fund-sell', '2025-01-27'],
      ['pending', '2025-01-24'], ['receivable', '2025-02-06'],
    ]))
    expect(ledger.find(({ id }) => id === 'sell')!.occurredAt.getTime())
      .toBeGreaterThan(ledger.find(({ id }) => id === 'buy')!.occurredAt.getTime())
  })

  it('没有美国工作日收盘证据时保留缺口，即使后续日期已有行情', () => {
    const ledger = tradingDayLedger([
      tx(us, 'held', 'BUY', '2025-01-30T23:00:00+08:00', 100, { quantity: 1, price: 100 }),
    ], [us], now)
    const observation: PriceObservationAtFn = () => ({
      close: 100, valuationDate: '2025-01-30', nextValuationDate: '2025-02-03', source: 'FIXTURE',
    })
    const [point] = computeWealthSeries(ledger, [us], [], new Date('2025-01-31'), new Date('2025-01-31'),
      () => 100, () => 1, observation, 'market')
    expect(point.valuationStatus).toBe('NO_UPDATE')
    expect(JSON.parse(point.valuationDetails)).toMatchObject([{ symbol: us.symbol, reason: 'PENDING' }])
  })

  it('T-1 日线未落库但实时报价给出昨收锚点时，navPoints 与 observationAt 同步输出上一开市日', () => {
    const prices = new Map([
      [us.symbol, {
        times: [Date.parse('2026-12-11T00:00:00Z')],
        closes: [100],
        valuationDates: ['2026-12-11'],
        sources: ['TENCENT'],
      }],
    ])
    const quotes = new Map([
      [us.symbol, {
        symbol: us.symbol,
        price: 96,
        prevClose: 98,
        changePct: (96 - 98) / 98,
        asOf: '2026-12-15T15:00:00Z',
        receivedAt: '2026-12-15T15:00:05Z',
        tradingDate: '2026-12-15',
        source: 'TENCENT',
        freshness: 'LIVE' as const,
      }],
    ])
    const { observationAt, navPoints } = buildTradingDayPriceLookup({
      marketAssets: [us],
      prices,
      quotes,
      today: '2026-12-15',
    })

    expect(observationAt(us.symbol, new Date('2026-12-14T00:00:00Z'))).toMatchObject({
      close: 98,
      valuationDate: '2026-12-14',
      live: false,
    })
    expect(navPoints(us.symbol)).toEqual([
      { date: '2026-12-11', nav: 100, source: 'TENCENT' },
      { date: '2026-12-14', nav: 98, source: 'TENCENT', valuationStatus: 'SETTLED' },
      { date: '2026-12-15', nav: 96, source: 'TENCENT', valuationStatus: 'LIVE' },
    ])

    const ledger = tradingDayLedger([
      tx(us, 'open', 'BUY', '2026-12-11T23:00:00+08:00', 1000, { quantity: 10, price: 100 }),
    ], [us], new Date('2026-12-15T20:00:00+08:00'))
    const assetSeries = buildAssetPerformanceSeries({
      asset: us,
      transactions: ledger,
      prices: navPoints(us.symbol),
      to: new Date('2026-12-14T00:00:00Z'),
      basis: 'market',
    })
    const groupSeries = combineAssetPerformanceSeries([{ cls: us.cls, points: assetSeries }])
    const dayPoint = performanceBetween(groupSeries, '2026-12-14', '2026-12-14').curve.find((item) => item.date === '2026-12-14')
    expect(dayPoint).toMatchObject({ dailyAmount: -20, valuationStatus: 'SETTLED' })
  })

  it('QDII 基金估算的昨收来自滞后的 T-2 净值时，绝不把 T-1 伪造成已结算', () => {
    const qdii: AssetInfo = { id: 'qdii', name: '纳指科技联接', symbol: '017091', cls: 'FUND', manual: false, currency: 'CNY' }
    const prices = new Map([
      [qdii.symbol, {
        times: [Date.parse('2026-12-16T00:00:00Z')],
        closes: [2.368],
        valuationDates: ['2026-12-16'],
        sources: ['EASTMONEY-FUND'],
      }],
    ])
    const quotes = new Map([
      [qdii.symbol, {
        symbol: qdii.symbol,
        price: 2.41,
        prevClose: 2.368,
        prevCloseDate: '2026-12-16',
        changePct: 2.41 / 2.368 - 1,
        asOf: '2026-12-18T02:35:00Z',
        receivedAt: '2026-12-18T02:35:00Z',
        tradingDate: '2026-12-18',
        source: 'FUND-ENGINE',
        kind: 'MODEL_ESTIMATE' as const,
        freshness: 'UNKNOWN' as const,
      }],
    ])
    const { observationAt, navPoints } = buildTradingDayPriceLookup({
      marketAssets: [qdii],
      prices,
      quotes,
      today: '2026-12-18',
    })

    expect(observationAt(qdii.symbol, new Date('2026-12-17T00:00:00Z'))).toMatchObject({
      close: 2.368,
      valuationDate: '2026-12-16',
    })
    expect(navPoints(qdii.symbol)).toEqual([
      { date: '2026-12-16', nav: 2.368, source: 'EASTMONEY-FUND' },
      { date: '2026-12-18', nav: 2.41, source: 'FUND-ENGINE', valuationStatus: 'LIVE' },
    ])
  })

  it('基金估算缺少 prevCloseDate 时不猜测 T-1 锚点，停牌场内 ETF 不写入当日假 0% 报价', () => {
    const qdii: AssetInfo = { id: 'qdii', name: '纳指联接', symbol: '040046', cls: 'FUND', manual: false, currency: 'CNY' }
    const etf: AssetInfo = { id: 'etf', name: '纳指ETF嘉实', symbol: '159501', cls: 'ETF', manual: false, currency: 'CNY' }
    const prices = new Map([
      [qdii.symbol, {
        times: [Date.parse('2026-12-16T00:00:00Z')],
        closes: [7.2041],
        valuationDates: ['2026-12-16'],
        sources: ['EASTMONEY-FUND'],
      }],
      [etf.symbol, {
        times: [Date.parse('2026-12-17T00:00:00Z')],
        closes: [1.981],
        valuationDates: ['2026-12-17'],
        sources: ['TENCENT'],
      }],
    ])
    const quotes = new Map([
      [qdii.symbol, {
        symbol: qdii.symbol,
        price: 7.3,
        prevClose: 7.2041,
        changePct: 7.3 / 7.2041 - 1,
        asOf: '2026-12-18T02:35:00Z',
        receivedAt: '2026-12-18T02:35:00Z',
        tradingDate: '2026-12-18',
        source: 'FUND-ENGINE',
        kind: 'MODEL_ESTIMATE' as const,
        freshness: 'UNKNOWN' as const,
      }],
      [etf.symbol, {
        symbol: etf.symbol,
        price: 1.981,
        prevClose: 1.981,
        changePct: 0,
        asOf: '2026-12-18T01:42:00Z',
        receivedAt: '2026-12-18T01:42:00Z',
        tradingDate: '2026-12-18',
        suspended: true,
        source: 'TENCENT',
        kind: 'MARKET' as const,
        freshness: 'LIVE' as const,
      }],
    ])
    const { navPoints } = buildTradingDayPriceLookup({
      marketAssets: [qdii, etf],
      prices,
      quotes,
      today: '2026-12-18',
    })

    expect(navPoints(qdii.symbol).map((point) => point.date)).toEqual(['2026-12-16', '2026-12-18'])
    expect(navPoints(etf.symbol)).toEqual([
      { date: '2026-12-17', nav: 1.981, source: 'TENCENT' },
    ])
  })
})
