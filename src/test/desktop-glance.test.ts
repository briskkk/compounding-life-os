import { describe, expect, it } from 'vitest'
import { buildDesktopGlance } from '@/lib/engine/desktop-glance'
import { emptyPosition, roundMoney, type LedgerTx } from '@/lib/engine/ledger'
import { observeLivePortfolio } from '@/lib/engine/live-portfolio'
import type { PerformanceCurvePoint } from '@/lib/engine/period-performance'
import { attributionDateKey } from '@/lib/engine/portfolio-day'
import { tradingDayLedger } from '@/lib/engine/trading-day'
import { dateKeyAt } from '@/lib/engine/watch-market'
import type { AssetInfo } from '@/lib/engine/types'
import { valuePosition, type ValuedPosition } from '@/lib/engine/valuation'
import type { EngineQuote, EngineState } from '@/lib/queries'
import { desktopGlanceFromInputs } from '@/lib/services/desktop-glance'
import { selectTradingDay, type TradingDayInputs } from '@/lib/services/trading-day-performance'

const broad: AssetInfo = { id: '510300', name: '沪深300', symbol: '510300', cls: 'ETF', currency: 'CNY', manual: false }
const mid: AssetInfo = { id: '510500', name: '中证500', symbol: '510500', cls: 'ETF', currency: 'CNY', manual: false }
const us: AssetInfo = { id: 'us', name: '美股', symbol: 'USAAPL', cls: 'STOCK', currency: 'USD', manual: false }

function point(overrides: Partial<PerformanceCurvePoint> = {}): PerformanceCurvePoint {
  return {
    date: '2026-11-26', pct: 0.1, amount: 20, dailyPct: 0.1, dailyAmount: 20, mwrPct: 0.1,
    netWorth: 220, returnBaseNetWorth: 200, valuationStatus: 'LIVE', valuationCoverage: 1,
    ...overrides,
  }
}
function quote(symbol: string, price: number, overrides: Partial<EngineQuote> = {}): EngineQuote {
  return {
    symbol, price, priceCny: price, prevClose: 10, prevCloseCny: 10, changePct: price / 10 - 1,
    tradingDate: '2026-11-26', asOf: '2026-11-26T07:40:00Z', source: 'test',
    kind: 'MARKET', freshness: 'LIVE', ...overrides,
  }
}
function holding(asset: AssetInfo, quantity: number, price: number): ValuedPosition {
  return valuePosition(
    { ...emptyPosition('account', asset.id), quantity, costBasis: quantity * 10 },
    asset,
    () => price,
  )
}
function book(assets: AssetInfo[], valued: ValuedPosition[], quotes: EngineQuote[], netWorth = 800, investable = 220): EngineState {
  return {
    assets, valued, quotes: new Map(quotes.map((item) => [item.symbol, item])),
    inTransit: 0, netWorth, investable, ledgerTxs: [], currencyRates: { CNY: 1, USD: 7, HKD: 0.9 },
  } as unknown as EngineState
}
function buy(asset: AssetInfo, at: string): LedgerTx {
  return {
    id: asset.id, accountId: 'account', assetId: asset.id, assetClass: asset.cls, currency: asset.currency,
    type: 'BUY', occurredAt: new Date(at), amount: 100, quantity: 10, price: 10, fee: 0,
  }
}
function inputsFor(
  assets: AssetInfo[],
  raw: LedgerTx[],
  now: Date,
  observationAt: TradingDayInputs['observationAt'],
  rateAt: TradingDayInputs['rateAt'] = () => 1,
): TradingDayInputs {
  return {
    assets,
    ledger: tradingDayLedger(raw, assets, now),
    rateAt,
    fxChangedAt: () => false,
    observationAt,
    navPoints: () => [],
    today: dateKeyAt(now),
  }
}

describe('桌面摘要对齐看盘市场交易日', () => {
  it('金额、百分比基准、覆盖和交易日与 selectTradingDay 相同，不采用北京归属昨收', () => {
    const now = new Date('2026-11-26T07:48:00Z')
    const assets = [broad, mid]
    const closes = new Map<string, { date: string; close: number }[]>([
      [broad.symbol, [{ date: '2026-11-24', close: 10 }, { date: '2026-11-25', close: 10 }, { date: '2026-11-26', close: 12 }]],
      [mid.symbol, [{ date: '2026-11-24', close: 10 }, { date: '2026-11-25', close: 10 }]],
    ])
    const inputs = inputsFor(assets, [buy(broad, '2026-11-24T02:00:00Z'), buy(mid, '2026-11-24T02:00:00Z')], now,
      (symbol, date) => {
        const bars = closes.get(symbol) ?? []
        const bar = bars.findLast((item) => item.date <= date.toISOString().slice(0, 10))
        return bar && { close: bar.close, valuationDate: bar.date, source: 'FIXTURE', live: bar.date === '2026-11-26' }
      })
    const state = book(assets, [holding(broad, 10, 12), holding(mid, 10, 8)], [quote(broad.symbol, 12), quote(mid.symbol, 8)])
    const selected = selectTradingDay(inputs, null)
    const glance = desktopGlanceFromInputs(state, now, inputs)
    const live = observeLivePortfolio(state, now)

    expect(selected.report?.dailyAmount).toBe(20)
    expect(selected.report?.dailyPct).toBeCloseTo(selected.report!.dailyAmount! / selected.report!.returnBaseNetWorth!)
    expect(glance.netWorth).toEqual({
      netWorth: 800,
      investable: 220,
      dayPnl: roundMoney(selected.report!.dailyAmount!),
      dayPct: roundMoney(selected.report!.dailyPct! * 100),
    })
    expect(glance.valuation.asOfDate).toBe(selected.report?.date)
    expect(glance.valuation.coveragePct).toBeCloseTo((selected.report!.valuationCoverage ?? 0) * 100)
    expect(glance.valuation.status).toBe('PARTIAL')
    expect(glance.netWorth.dayPnl).not.toBe(roundMoney(live.summary.pnlCny))
    expect(glance.valuation.coveragePct).not.toBeCloseTo((live.coverage ?? 0) * 100)
    expect(live.summary.pnlCny).toBe(0)
  })

  it('同一本账和同一报价时，glance 与昨收观察也能得到同一个交易日数字', () => {
    const now = new Date('2026-11-26T07:48:00Z')
    const inputs = inputsFor([broad], [buy(broad, '2026-11-25T02:00:00Z')], now, (symbol, date) => {
      if (symbol !== broad.symbol) return undefined
      const day = date.toISOString().slice(0, 10)
      if (day < '2026-11-25') return undefined
      const fresh = day >= '2026-11-26'
      return { close: fresh ? 12 : 10, valuationDate: fresh ? '2026-11-26' : '2026-11-25', source: 'FIXTURE', live: fresh }
    })
    const state = book([broad], [holding(broad, 10, 12)], [quote(broad.symbol, 12)], 120, 120)
    const glance = desktopGlanceFromInputs(state, now, inputs)
    const live = observeLivePortfolio(state, now)
    expect(glance.netWorth.dayPnl).toBe(20)
    expect(glance.netWorth.dayPnl).toBe(roundMoney(live.summary.pnlCny))
    expect(glance.netWorth.dayPct).toBe(roundMoney((live.summary.pnlPct ?? 0) * 100))
    expect(glance.valuation).toMatchObject({
      asOfDate: '2026-11-26', status: 'LIVE', coveragePct: 100, quoteAsOf: '2026-11-26T07:40:00.000Z',
    })
  })

  it('asOfDate 是市场交易日，美股不改写成北京归属日', () => {
    const now = new Date('2026-11-21T02:00:00Z')
    const inputs = inputsFor([us], [buy(us, '2026-11-19T15:00:00Z')], now, (symbol, date) => {
      if (symbol !== us.symbol) return undefined
      const day = date.toISOString().slice(0, 10)
      if (day < '2026-11-19') return undefined
      const session = day >= '2026-11-20' ? '2026-11-20' : '2026-11-19'
      return { close: session === '2026-11-20' ? 110 : 100, valuationDate: session, source: 'FIXTURE' }
    }, () => 7)
    const state = book([us], [holding(us, 10, 110)], [quote(us.symbol, 110, {
      tradingDate: '2026-11-20', asOf: '2026-11-20T21:00:00Z', priceCny: 770, prevCloseCny: 700,
    })])
    const glance = desktopGlanceFromInputs(state, now, inputs)
    expect(glance.valuation.asOfDate).toBe('2026-11-20')
    expect(glance.valuation.asOfDate).not.toBe(attributionDateKey(us, '2026-11-20'))
    expect(glance.netWorth.dayPnl).toBe(roundMoney(selectTradingDay(inputs, null).report!.dailyAmount!))
  })

  it('没有收益观察时不补零；报价时点不能冒充交易日', () => {
    const now = new Date('2026-11-26T07:48:00Z')
    const empty = inputsFor([], [], now, () => undefined)
    const state = book([], [], [])
    const glance = desktopGlanceFromInputs(state, now, empty)
    expect(glance.netWorth.dayPnl).toBeNull()
    expect(glance.netWorth.dayPct).toBeNull()
    expect(glance.valuation).toMatchObject({ status: 'UNAVAILABLE', asOfDate: null, quoteAsOf: null, coveragePct: null })

    const unknown = buildDesktopGlance(book([broad], [holding(broad, 10, 12)], [quote(broad.symbol, 12, { freshness: 'UNKNOWN' })]), now, point())
    expect(unknown.valuation.quoteAsOf).toBeNull()
    expect(unknown.valuation.asOfDate).toBe('2026-11-26')
  })

  it('状态跟随看盘估值状态，覆盖率是同一估值覆盖而不是昨收覆盖', () => {
    const now = new Date('2026-11-26T07:48:00Z')
    const state = book([broad], [holding(broad, 10, 12)], [quote(broad.symbol, 12)])
    expect(buildDesktopGlance(state, now, point({ valuationStatus: 'SETTLED', valuationCoverage: 0.77 })).valuation)
      .toMatchObject({ status: 'SETTLED', coveragePct: 77, asOfDate: '2026-11-26' })
    expect(buildDesktopGlance(state, now, point({ valuationStatus: 'PARTIAL', valuationCoverage: 0.77, dailyPct: -0.002 })).valuation.status)
      .toBe('PARTIAL')
    expect(buildDesktopGlance(state, now, point({ dailyPct: null, dailyAmount: 20 })).netWorth.dayPct).toBeNull()
    expect(buildDesktopGlance(state, now, point({ valuationCoverage: null })).valuation.coveragePct).toBeNull()
    expect(buildDesktopGlance(state, now, null).valuation.status).toBe('UNAVAILABLE')
  })
})
