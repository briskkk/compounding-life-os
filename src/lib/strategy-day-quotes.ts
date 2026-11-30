import { isInvestableAsset } from './asset-classification'
import { prisma } from './db'
import { attributionDateKey, exchangeDateForAttribution } from './engine/portfolio-day'
import { dateKeyAt } from './engine/watch-market'
import { fundNavDayRange } from './market/fund-nav'
import { cnyRateFor } from './market/fx'
import { loadLatestPersistedQuotes } from './market/persist'
import type { EngineState } from './queries'

export async function loadStrategyDayQuotes(state: EngineState, now: Date) {
  const date = dateKeyAt(now)
  const quotes = new Map(state.quotes)
  const needsBars = new Map<string, string[]>()
  for (const asset of state.assets.filter(isInvestableAsset)) {
    if (asset.manual || asset.cls === 'CASH') continue
    const current = quotes.get(asset.symbol)
    if (!current) continue // 引擎仅为当前持仓或当日交易加载行情，避免查询每个历史资产。
    if (!current.source.startsWith('PERSISTED:') && current.prevCloseCny > 0
      && attributionDateKey(asset, current.tradingDate) === date) continue
    quotes.delete(asset.symbol)
    const exchangeDay = exchangeDateForAttribution(asset, date)
    const symbols = needsBars.get(exchangeDay) ?? []
    symbols.push(asset.symbol)
    needsBars.set(exchangeDay, symbols)
  }
  const rates = { USDCNY: state.currencyRates.USD, HKDCNY: state.currencyRates.HKD }
  for (const bars of await Promise.all([...needsBars].map(([day, symbols]) =>
    loadLatestPersistedQuotes(prisma, symbols, { before: fundNavDayRange(day)!.to, requirePrevious: true })))) {
    for (const [symbol, quote] of bars) {
      const rate = cnyRateFor(symbol, rates)
      quotes.set(symbol, { ...quote, priceCny: quote.price * rate, prevCloseCny: quote.prevClose * rate })
    }
  }
  return quotes
}
