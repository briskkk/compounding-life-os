// 北京归属日的实时报价观察。看盘顶部和桌面 glance 不使用这里，它们走市场交易日回放。
import { isPortfolioAssetClass } from '@/lib/asset-classification'
import type { EngineState } from '@/lib/queries'
import { mergePositionsByAsset } from './merge'
import { hasDailyPositionActivity } from './daily-trades'
import { dailyQuoteValuation, summarizeDailyPortfolio } from './daily-pnl'

export function observeLivePortfolio(
  state: Pick<EngineState, 'valued' | 'quotes' | 'inTransit'>,
  now: Date,
) {
  const positions = mergePositionsByAsset(
    state.valued.filter((position) => isPortfolioAssetClass(position.asset.cls)),
  ).filter(hasDailyPositionActivity)
  const market = positions
    .filter((position) => position.asset.cls !== 'CASH' && position.asset.cls !== 'REAL_ESTATE' && (position.priceSource === 'MARKET' || !position.asset.manual))
    .map((position) => {
      const quote = state.quotes.get(position.asset.symbol)
      const valuation = dailyQuoteValuation({
        quantity: position.quantity,
        dailyActivity: position.dailyActivity,
        quote: quote ? {
          price: quote.priceCny,
          prevClose: quote.prevCloseCny,
          tradingDate: quote.tradingDate,
        } : null,
        fallbackValueCny: position.investable,
        asset: position.asset,
        now,
      })
      return { asset: position.asset, quote, ...valuation }
    })
  const staticInvestable = positions
    .filter((position) => position.asset.cls === 'CASH' || position.asset.cls === 'REAL_ESTATE' || (position.asset.manual && position.priceSource !== 'MARKET'))
    .reduce((sum, position) => sum + position.investable, 0) + state.inTransit
  const marketValue = market.reduce((sum, item) => sum + Math.abs(item.currentValueCny), 0)
  const coveredValue = market.reduce(
    (sum, item) => sum + (item.previousValueCny == null ? 0 : Math.abs(item.currentValueCny)),
    0,
  )
  return {
    market,
    marketValue,
    coverage: marketValue > 0 ? coveredValue / marketValue : null,
    summary: summarizeDailyPortfolio(market, staticInvestable),
  }
}
