import { describe, expect, it } from 'vitest'
import { xirr } from '@/lib/engine/attribution'
import { investmentHistoryResult, monthlyPath, twrEvidence } from '@/lib/engine/investment-history'
import type { LedgerTx } from '@/lib/engine/ledger'
import { performanceBetween, type PerformancePoint } from '@/lib/engine/period-performance'
import { buildPositionItem } from '@/lib/engine/position-view'
import { monthDailyPoints } from '@/lib/engine/returns-calendar'
import { riskMetrics } from '@/lib/engine/risk'
import { summarizeStrategyDay } from '@/lib/engine/strategy-groups'
import { scopeTradingDayLedger, tradingDayLedger } from '@/lib/engine/trading-day'
import type { AssetInfo } from '@/lib/engine/types'
import { strategyTradingDayReturns } from '@/lib/group-performance'
import { fxValuation } from '@/lib/market/fx'
import type { EngineState } from '@/lib/queries'
import { loadTradingDayPositions } from '@/lib/services/trading-day-positions'
import { tradingDayPortfolio, tradingDayXirrFlows, tradingDayXirrTerminalValue } from '@/lib/services/trading-day-performance'

const stock: AssetInfo = { id: 'stock', name: '示例股票', symbol: '600519', cls: 'STOCK', currency: 'CNY', manual: false }
const cash: AssetInfo = { id: 'cash', name: '人民币现金', symbol: 'CASH-CNY', cls: 'CASH', currency: 'CNY', manual: false }
const usd: AssetInfo = { ...cash, id: 'usd', name: '美元现金', currency: 'USD', symbol: 'CASH-USD' }
const start = '2026-11-25'
const end = '2026-11-26'
const now = new Date(end + 'T08:00:00Z')
const flowTotals = { deposits: 0, withdrawals: 0, buys: 0, sells: 0, dividends: 0, fees: 0, interestIncome: 0 }

function tx(asset: AssetInfo, id: string, type: LedgerTx['type'], at: string, amount: number, fields: Partial<LedgerTx> = {}): LedgerTx {
  return {
    id, assetId: asset.id, assetClass: asset.cls, accountId: 'account', currency: asset.currency,
    type, occurredAt: new Date(at), amount, fee: 0, quantity: null, price: null, ...fields,
  }
}

function inputsFor(assets: AssetInfo[], raw: LedgerTx[], closes: { date: string; nav: number }[] = []) {
  const ledger = tradingDayLedger(raw, assets, now)
  const { rateAt, fxChangedAt } = fxValuation(new Map([
    ['USDCNY', { times: [Date.parse(start), Date.parse(end)], rates: [7, 7.1] }],
  ]), { USDCNY: 7.5, HKDCNY: 0.9 })
  return {
    assets, ledger, rateAt, fxChangedAt, today: end,
    navPoints: (symbol: string) => symbol === stock.symbol ? closes : [],
    observationAt: (symbol: string, date: Date) => {
      if (symbol !== stock.symbol) return undefined
      const quote = closes.findLast((item) => Date.parse(item.date) <= date.getTime())
      return quote && { close: quote.nav, valuationDate: quote.date, source: 'FIXTURE' }
    },
  }
}

function stateWith(ledgerTxs: LedgerTx[], held: AssetInfo = stock) {
  return { ledgerTxs, quotes: new Map(), valued: [{
    assetId: held.id, asset: held, quantity: 1, value: 110, costCny: 100,
  }] } as EngineState
}

describe('收益报表勾稽', () => {
  it('XIRR 与净投入纳入无现金腿的买入，XIRR 保留真实时刻', () => {
    const investmentAt = '2025-11-26T18:23:00Z'
    const terminalAt = new Date('2026-11-26T18:23:00Z')
    const raw = [
      tx(cash, 'deposit', 'DEPOSIT', investmentAt, 1000),
      tx(stock, 'buy', 'BUY', investmentAt, 1000, { quantity: 10, price: 100 }),
    ]
    const inputs = inputsFor([stock, cash], raw, [{ date: end, nav: 120 }])
    const series = tradingDayPortfolio(inputs)
    expect(series.at(-1)).toMatchObject({ netWorth: 2200, contributions: 2000 })
    const flows = tradingDayXirrFlows(inputs.ledger, raw, inputs.rateAt, terminalAt)
    expect(flows).toHaveLength(2)
    expect(flows.every(({ date }) => date.toISOString() === '2025-11-26T18:23:00.000Z')).toBe(true)
    expect(xirr(flows, 2200, terminalAt)).toBeCloseTo(0.1)
  })

  it('截断自然月前先识别跨月结算，长期资产现金腿进入投资范围时视为外部流', () => {
    const fund: AssetInfo = { ...stock, id: 'fund', symbol: '110022', cls: 'FUND' }
    const employeeShares: AssetInfo = { ...stock, id: 'employee', cls: 'HUAWEI_STOCK', manual: true }
    const raw = [
      tx(fund, 'redemption', 'SELL', '2026-09-28T05:00:00Z', 500),
      tx(cash, 'cash-arrival', 'DEPOSIT', '2026-10-09T05:00:00Z', 500, { internal: true, settleOfId: 'redemption' }),
      tx(employeeShares, 'distribution', 'DIVIDEND', '2026-09-30T09:00:00Z', 100),
      tx(cash, 'external-arrival', 'DEPOSIT', '2026-09-30T09:00:00Z', 100, { internal: true, settleOfId: 'distribution' }),
    ]
    const inputs = inputsFor([fund, cash, employeeShares], raw)
    const scoped = scopeTradingDayLedger(inputs.ledger, new Set([cash.id, fund.id]))
    const flows = tradingDayXirrFlows(scoped, raw, inputs.rateAt, now, { startDate: '2026-09-01', endDate: '2026-09-30' })
    expect(flows).toEqual([{ date: new Date('2026-09-30T09:00:00Z'), amount: -100 }])
  })

  it('刚申请赎回时 XIRR 终值仅计在途，到账后仅计现金', () => {
    const fund: AssetInfo = { ...stock, id: 'fund', symbol: '110022', cls: 'FUND' }
    const raw = [
      tx(fund, 'buy', 'BUY', '2026-11-24T01:00:00Z', 500, { quantity: 5, price: 100 }),
      tx(fund, 'redeem', 'SELL', '2026-11-26T01:00:00Z', 500, { quantity: 5, price: 100 }),
      tx(cash, 'arrival', 'DEPOSIT', '2026-11-30T01:00:00Z', 500, { internal: true, settleOfId: 'redeem' }),
    ]
    const state = { ...stateWith(raw), assets: [fund, cash], currencyRates: { CNY: 1, USD: 7, HKD: 0.9 } }
    expect(tradingDayXirrTerminalValue(state, now)).toBe(500)
    expect(tradingDayXirrTerminalValue(state, new Date('2026-11-30T02:00:00Z'))).toBe(500)
  })

  it('已存档汇率令现金日收益、月度路径、长期收益和账户归因一致', async () => {
    const raw = [tx(usd, 'deposit', 'DEPOSIT', start, 1000)]
    const inputs = inputsFor([usd], raw)
    const series = tradingDayPortfolio(inputs)
    const range = { scope: 'INCEPTION' as const, label: '成立以来', startDate: start, endDate: end, inceptionDate: start }
    const result = investmentHistoryResult({
      range, sleeveSeries: series, flows: flowTotals,
      watermark: { ledgerWatermark: 'FIXTURE', priceWatermark: null, asOf: end, methodVersion: 'fixture' },
    })
    const session = await loadTradingDayPositions(stateWith(raw, usd), now, inputs)
    expect(monthDailyPoints(series, '2026-11').get(end)?.dailyAmount).toBe(100)
    expect(monthlyPath(series, start, end)[0].investGain).toBe(100)
    expect(result.bridge).toEqual({ openingValue: 0, netInflow: 7000, endingValue: 7100, investGain: 100 })
    expect(session.byAccount.get('account')).toBe(100)
    expect(session.accountResidual).toBe(0)
  })

  it('现金利息和缺昨收的首仓按已知证据计入账户，股票结算不重复计入现金盈亏', async () => {
    const raw = [
      tx(cash, 'funding', 'DEPOSIT', start, 100),
      tx(stock, 'new', 'BUY', end, 100, { quantity: 1, price: 100 }),
      tx(cash, 'settlement', 'WITHDRAW', end, 100, { settleOfId: 'new', internal: true }),
      tx(cash, 'interest', 'INTEREST', end, 10),
    ]
    const state = stateWith(raw)
    const inputs = inputsFor([stock, cash], raw, [{ date: end, nav: 110 }])
    const session = await loadTradingDayPositions(state, now, inputs)
    expect(session.report?.dailyAmount).toBe(20)
    expect(session.byAsset.get(stock.id)?.amount).toBe(10)
    expect(session.byAsset.get(cash.id)?.amount).toBe(10)
    expect(session.byAccount.get('account')).toBe(20)
    expect(session.accountResidual).toBe(0)
    const position = state.valued[0]
    expect(buildPositionItem(position, undefined, now, { date: end }).dayPnlStatus).toBe('UNAVAILABLE')
    expect(buildPositionItem(position, undefined, now, { date: end, mark: { amount: 0, basis: 100 } }).dayPnlStatus).toBe('OBSERVED')
  })

  it('热力图使用分组历史的同日 TWR，仓位调整后的百分比仍可解释标的贡献', () => {
    const raw = [
      tx(stock, 'start', 'BUY', start, 100, { quantity: 1, price: 100 }),
      tx(stock, 'add', 'BUY', end, 100, { quantity: 1, price: 100 }),
    ]
    const inputs = inputsFor([stock], raw, [{ date: start, nav: 100 }, { date: end, nav: 110 }])
    const groupReturns = strategyTradingDayReturns(stateWith(raw), [{ ...stock, strategyGroup: '成长' }], inputs, now, end)
    const { groups } = summarizeStrategyDay([{
      group: '成长', baseline: 200,
      holding: { id: stock.id, name: stock.name, symbol: stock.symbol, value: 220, pnl: 20, pct: 0.1, status: 'market', closed: false },
    }], 20, groupReturns)
    expect(groups[0].pnl).toBe(20)
    expect(groups[0].pct).toBeCloseTo(0.2)
    expect(groups[0].holdings[0].pct).toBe(0.1)
  })

  it('缺完整时点证据且净值路径失效时保留金额，支持有证据的子区间链接', () => {
    const series: PerformancePoint[] = [
      { date: '2026-11-24', netWorth: 12, contributions: 12 },
      { date: start, netWorth: 612, contributions: 1012 },
      { date: end, netWorth: 650, contributions: 1012 },
    ]
    const unsplit = performanceBetween(series, start, end)
    expect(unsplit).toMatchObject({ amount: -362, pct: null, annualizedPct: null, twrStatus: 'INVALID_CAPITAL' })
    expect(unsplit.curve.at(-1)?.pct).toBeNull()
    expect(riskMetrics(unsplit.curve)).toEqual({ maxDrawdown: null, volatility: null, sharpe: null })
    expect(performanceBetween(series, end, end).pct).toBeCloseTo(38 / 612)

    series[1].flowValuations = [{ valueBefore: 12, amount: 1000 }]
    const split = performanceBetween(series, start, end)
    expect(split.amount).toBe(-362)
    expect(split.curve[1].dailyPct).toBeCloseTo(612 / 1012 - 1)
    expect(split.pct).toBeCloseTo(650 / 1012 - 1)
  })

  it('人民币现金可按实际出入金时点估值，年化使用实际估值起止日', () => {
    const raw = [
      tx(cash, 'funding', 'DEPOSIT', start, 100),
      tx(cash, 'interest', 'INTEREST', end + 'T01:00:00Z', 10),
      tx(cash, 'additional', 'DEPOSIT', end + 'T04:00:00Z', 100),
    ]
    const series = tradingDayPortfolio(inputsFor([cash], raw))
    expect(series.at(-1)?.flowValuations).toEqual([{ valueBefore: 110, amount: 100 }])
    expect(performanceBetween(series, end, end).pct).toBeCloseTo(0.1)

    const valuations: PerformancePoint[] = [
      { date: '2026-10-27', netWorth: 1000, contributions: 0 },
      { date: '2026-10-28', netWorth: 1000, contributions: 0, valuationStatus: 'NO_UPDATE' },
      { date: end, netWorth: 1010, contributions: 0 },
    ]
    const period = performanceBetween(valuations, '2026-10-29', end)
    expect(period).toMatchObject({ twrBasisDate: '2026-10-27', twrAsOfDate: end })
    expect(period.annualizedPct).toBeCloseTo(1.01 ** (365 / 30) - 1)
    expect(twrEvidence(valuations, '2026-10-29', end).annualizedPct).toBe(period.annualizedPct)
  })
})
