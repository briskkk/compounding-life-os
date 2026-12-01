import { describe, expect, it } from 'vitest'
import { parseYahooIndexQuote } from '@/lib/market/yahoo'

const sessionTime = Date.parse('2026-12-01T02:38:10Z') / 1000

describe('看盘海外指数报价', () => {
  it('用上个交易日收盘点位计算涨跌，并保留市场当地交易日', () => {
    const meta = {
      symbol: '^SOX', instrumentType: 'INDEX', regularMarketTime: sessionTime,
      regularMarketPrice: 120, previousClose: 100, chartPreviousClose: 90,
    }
    const quote = parseYahooIndexQuote({ chart: { result: [{ meta }] } }, '^SOX', 'America/New_York')
    expect(quote).toMatchObject({ price: 120, prevClose: 100, tradingDate: '2026-11-30', source: 'YAHOO' })
    expect(quote?.changePct).toBeCloseTo(0.2, 10)
  })

  it('缺少昨收时保留可观测点位，拒绝不同标的或缺时间的记录', () => {
    const meta = { symbol: '^GSPC', instrumentType: 'INDEX', regularMarketPrice: 5373.77, regularMarketTime: sessionTime }
    const json = { chart: { result: [{ meta }] } }
    expect(parseYahooIndexQuote(json, '^GSPC', 'America/New_York')).toMatchObject({
      price: 5373.77, prevClose: 0, tradingDate: '2026-11-30',
    })
    expect(parseYahooIndexQuote(json, '^SOX', 'America/New_York')).toBeNull()
    expect(parseYahooIndexQuote({ chart: { result: [{ meta: { ...meta, regularMarketTime: 0 } }] } }, '^GSPC', 'America/New_York')).toBeNull()
  })
})
