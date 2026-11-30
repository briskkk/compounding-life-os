import assert from 'node:assert/strict'
import { test } from 'vitest'
import { dailyReportSchema, type ReportSnapshot } from '@/lib/daily-report-contract'
import { calculateReport } from '@/lib/investment-daily-calculation'

const sample = (): ReportSnapshot => ({
  date: '2026-11-27', syncedAt: '2026-11-30T08:00:00Z',
  rates: { CNY: 1, USD: 7 },
  capital: [{ amount: 300, currency: 'CNY' }],
  assets: [
    { id: 'cn', name: '境内', currency: 'CNY', us: false, fund: false, sessions: [
      { day: '2026-11-27', startQty: 10, endQty: 10, close: 11, previousClose: 10, unpricedEvent: false, trades: [] },
    ], operations: [] },
    { id: 'us', name: '美股', currency: 'USD', us: true, fund: false, sessions: [
      { day: '2026-11-26', startQty: 10, endQty: 10, close: 9, previousClose: 10, unpricedEvent: false, trades: [] },
      { day: '2026-11-27', startQty: 10, endQty: 11, close: 11, previousClose: 9, unpricedEvent: false,
        trades: [{ type: 'BUY', quantity: 1, price: 10, amount: 10, fee: 1, pending: false }] },
    ], operations: [
      { type: 'BUY', quantity: 1, price: 10, amount: 10, fee: 1, pending: false,
        t: Date.parse('2026-11-28T01:00:00+08:00'), beijingDay: '2026-11-28', exchangeDay: '2026-11-27' },
    ] },
  ],
})

test('市场交易日配对当晚美股，北京归属日用前一场；跨午夜操作随所选口径归属', () => {
  const market = dailyReportSchema.parse(calculateReport(sample(), 'market'))
  assert.equal(market.pnl, 150)
  assert.equal(market.pct, 14.563107)
  assert.equal(market.leaders[0].name, '美股')
  assert.equal(market.operations[0].amount, 70)
  const beijing = dailyReportSchema.parse(calculateReport(sample(), 'beijing'))
  assert.equal(beijing.pnl, -60)
  assert.equal(beijing.remainingPnl, -70)
  assert.equal(beijing.operations.length, 0)
})

test('休市缺价不借另一场，缺汇率时隐藏无法核实的组合收益率', () => {
  const snapshot = sample()
  snapshot.assets[1].sessions[0].close = null
  assert.equal(calculateReport(snapshot, 'beijing').pnl, 10)
  assert.equal(calculateReport(snapshot, 'beijing').valuation.status, 'PARTIAL')
  snapshot.rates.USD = null
  const report = dailyReportSchema.parse(calculateReport(snapshot, 'market'))
  assert.equal(report.pnl, 10)
  assert.equal(report.pct, null)
  assert.equal(report.unknownOperations, 1)
})

test('场外基金用实际成交额及净值日，买入份额舍入不被算作收益', () => {
  const snapshot = sample()
  const fund = snapshot.assets[0]
  snapshot.assets = [fund]
  fund.fund = true
  Object.assign(fund.sessions[0], { endQty: 12, close: 11, trades: [
    { type: 'BUY', quantity: 2, amount: 21.99, price: 11, fee: 0.01, pending: false },
  ] })
  assert.equal(calculateReport(snapshot, 'market').pnl, 10)
  fund.sessions[0].endQty = 13
  assert.equal(calculateReport(snapshot, 'market').pnl, null)
})

test('已选场次的分钟点驱动分时曲线，缺分钟行情的资产不进入曲线', () => {
  const snapshot = sample()
  const us = snapshot.assets[1]
  const timing = (hour: string) => Date.parse(`2026-11-27T${hour}:00-05:00`)
  us.sessions[1].trades[0].t = timing('11:00')
  us.sessions[1].minutes = [
    { t: timing('09:30'), price: 10 },
    { t: timing('11:00'), price: 10.5 },
    { t: timing('13:00'), price: 11 },
  ]
  const computed = dailyReportSchema.parse(calculateReport(snapshot, 'market'))
  assert.deepEqual(computed.curve.map((point) => point.pnl), [70, 101.5, 140])
  assert.deepEqual(computed.curveCoverage, { sampled: 1, eligible: 2 })
  assert.equal(computed.pnl, 150)
  assert.equal(dailyReportSchema.parse(calculateReport(snapshot, 'beijing')).curveStatus, 'UNAVAILABLE')
})

test('场外基金发生份额变动时，日报收益保留且不把申购时间当盘中成交', () => {
  const snapshot = sample()
  const [fund] = snapshot.assets
  fund.fund = true
  Object.assign(fund.sessions[0], { endQty: 12, trades: [{
    type: 'BUY', quantity: 2, amount: 22, price: 11, fee: 0, pending: false,
    t: Date.parse('2026-11-27T10:00:00+08:00'),
  }], minutes: [
    { t: Date.parse('2026-11-27T09:30:00+08:00'), price: 10 },
    { t: Date.parse('2026-11-27T11:00:00+08:00'), price: 10.5 },
  ] })
  const report = dailyReportSchema.parse(calculateReport(snapshot, 'market'))
  assert.equal(report.pnl, 150)
  assert.equal(report.curveStatus, 'UNAVAILABLE')
})
