import { describe, expect, it } from 'vitest'
import { buildStrategyDayGroups, prepareStrategyDay } from '@/lib/engine/strategy-groups'
import { foldTransactions, type LedgerTx } from '@/lib/engine/ledger'
import { positionsWithDailyActivity } from '@/lib/engine/daily-trades'
import { valuePositions } from '@/lib/engine/valuation'
import type { AssetInfo } from '@/lib/engine/types'
import type { EngineQuote } from '@/lib/queries'

const now = new Date('2026-11-30T15:30:00+08:00')
const rates = { CNY: 1, USD: 7, HKD: 1 }

function trade(asset: AssetInfo, quantity: number, at: string, type: 'BUY' | 'SELL' = 'BUY', price = 10, fee = 0, accountId = 'a'): LedgerTx {
  return {
    assetId: asset.id, assetClass: asset.cls, accountId, type,
    quantity, price, fee, amount: quantity * price, occurredAt: new Date(at),
  }
}

function quote(asset: AssetInfo, price: number, prior: number, tradingDate = '2026-11-30', kind: EngineQuote['kind'] = 'MARKET'): EngineQuote {
  const rate = rates[asset.currency as keyof typeof rates] ?? 1
  return {
    symbol: asset.symbol, price, prevClose: prior, tradingDate, source: 'test',
    changePct: price / prior - 1, asOf: now.toISOString(), kind,
    priceCny: price * rate, prevCloseCny: prior * rate,
  }
}

function state(assets: AssetInfo[], txs: LedgerTx[], quotes: Map<string, EngineQuote>, at = now) {
  const byId = new Map(assets.map((asset) => [asset.id, asset]))
  const positions = positionsWithDailyActivity(foldTransactions(txs), txs, byId, at)
  return {
    assets, ledgerTxs: txs, currencyRates: rates,
    valued: valuePositions(positions, byId, (symbol) => quotes.get(symbol)?.priceCny, (currency) => rates[currency as keyof typeof rates] ?? 1),
  }
}

function groups(
  loaded: ReturnType<typeof state>,
  names: Map<string, string>,
  quotes: Map<string, EngineQuote>,
  at: Date,
) {
  return buildStrategyDayGroups(prepareStrategyDay(loaded, names, quotes, at), new Map(), new Map(), at)
}

const stock: AssetInfo = { id: 'a', name: '股票', symbol: '600519', cls: 'STOCK', manual: false, currency: 'CNY' }
const fund: AssetInfo = { ...stock, id: 'f', name: '基金', symbol: '110022', cls: 'FUND' }
const us: AssetInfo = { ...stock, id: 'us', name: 'VOO', symbol: 'USVOO', cls: 'ETF', currency: 'USD' }

describe('组合分组当日表现', () => {
  it('跨账户合并持仓，按账本成交和费用计算盈亏，清仓组市值为零仍有贡献', () => {
    const etf: AssetInfo = { ...stock, id: 'e', symbol: '510300', cls: 'ETF' }
    const home: AssetInfo = { ...stock, id: 'h', symbol: 'HOME', cls: 'REAL_ESTATE', manual: true }
    const txs = [
      trade(stock, 100, '2026-11-27T10:00:00+08:00'),
      trade(stock, 100, '2026-11-30T10:00:00+08:00', 'SELL', 11, 5),
      trade(etf, 40, '2026-11-26T10:00:00+08:00'),
      trade(etf, 10, '2026-11-30T10:00:00+08:00', 'BUY', 11, 3, 'b'),
      trade(home, 1, '2026-11-26T10:00:00+08:00', 'BUY', 2000),
    ]
    const quotes = new Map([[stock.symbol, quote(stock, 11, 10)], [etf.symbol, quote(etf, 12, 10)]])
    const result = groups(state([stock, etf, home], txs, quotes),
      new Map([[stock.id, 'A股卫星'], [etf.id, 'A股宽基']]), quotes, now)
    expect(result.total).toBe(600)
    expect(result.groups).toMatchObject([
      { name: 'A股宽基', value: 600, weight: 1, pnl: 87, holdings: [{ id: etf.id, pnl: 87 }] },
      { name: 'A股卫星', value: 0, weight: 0, pnl: 95, pct: null, holdings: [{ id: stock.id, closed: true, pnl: 95 }] },
    ])
  })

  it('显示基金估值和覆盖缺口，缺基准的资产不产生虚构的零盈亏', () => {
    const quotes = new Map([[fund.symbol, quote(fund, 11, 10, '2026-11-30', 'OFFICIAL_ESTIMATE')]])
    const txs = [trade(stock, 100, '2026-11-26T10:00:00+08:00'), trade(fund, 100, '2026-11-26T10:00:00+08:00')]
    const result = groups(state([stock, fund], txs, quotes), new Map(), quotes, now)
    expect(result.groups).toMatchObject([{
      name: '未分组', value: 2100, pnl: 100, pct: 0.05, partial: true, estimated: true,
      holdings: [{ id: fund.id, status: 'estimate', pnl: 100 }, { id: stock.id, status: 'missing', pnl: null }],
    }])
    const empty = groups(state([fund], txs, new Map()), new Map(), new Map(), now)
    expect(empty.groups).toMatchObject([{ pnl: null, pct: null, partial: true, holdings: [{ status: 'waiting-nav' }] }])
  })

  it('晚间美股次日场次只影响当前仓位，盈亏仍使用当天归属的报价与份额', () => {
    const at = new Date('2026-12-01T23:00:00+08:00')
    const ledger = [
      trade(us, 10, '2026-11-27T23:00:00+08:00'),
      trade(us, 4, '2026-12-01T22:55:00+08:00', 'BUY', 12),
    ]
    const live = new Map([[us.symbol, quote(us, 12, 11, '2026-12-01')]])
    const prior = new Map([[us.symbol, quote(us, 11, 10, '2026-11-30')]])
    const loaded = state([us], ledger, live, at)
    const result = groups(loaded, new Map([[us.id, '海外宽基']]), prior, at)
    expect(result.groups).toMatchObject([{ value: 1176, pnl: 70, pct: 0.1 }])
    expect(groups(loaded, new Map(), live, at).groups).toMatchObject([{ pnl: null, pct: null }])
  })

  it('分组跟随看盘报价更新，次日最新价只改变市值，估值不能覆盖已确认净值', () => {
    const at = new Date('2026-12-01T23:00:00+08:00')
    const ledger = [
      trade(us, 10, '2026-11-27T23:00:00+08:00'),
      trade(fund, 100, '2026-11-27T10:00:00+08:00'),
    ]
    const names = new Map([[us.id, '海外'], [fund.id, '基金']])
    const official = quote(fund, 11, 10, '2026-12-01', 'OFFICIAL_NAV')
    const nextSession = quote(us, 12, 11, '2026-12-01')
    const lastSession = quote(us, 11, 10, '2026-11-30')
    const lateEstimate = quote(fund, 12, 10, '2026-12-01', 'MODEL_ESTIMATE')
    const snapshot = prepareStrategyDay(state([us, fund], ledger, new Map([[fund.symbol, official]]), at),
      names, new Map([[fund.symbol, official]]), at)
    const result = buildStrategyDayGroups(snapshot, new Map([[us.symbol, nextSession], [fund.symbol, lateEstimate]]),
      new Map([[us.symbol, lastSession], [fund.symbol, lateEstimate]]), at)
    expect(result.groups).toMatchObject([
      { name: '基金', value: 1100, pnl: 100, estimated: false, holdings: [{ status: 'nav' }] },
      { name: '海外', value: 840, pnl: 70, pct: 0.1 },
    ])

    const yesterday = quote(fund, 10, 9, '2026-11-30', 'OFFICIAL_NAV')
    const priorQuotes = new Map([[fund.symbol, yesterday]])
    const pending = prepareStrategyDay(state([fund], ledger, priorQuotes, at), names, priorQuotes, at)
    const estimate = new Map([[fund.symbol, lateEstimate]])
    expect(buildStrategyDayGroups(pending, estimate, estimate, at).groups).toMatchObject([
      { name: '基金', value: 1200, pnl: 200, estimated: true },
    ])
  })
})
