import { isInvestableAsset } from '@/lib/asset-classification'
import type { EngineQuote, EngineState } from '@/lib/queries'
import { exchangeTimeToIso } from '@/lib/market/quote-time'
import { dailyQuoteValuation, summarizeDailyPortfolio } from './daily-pnl'
import { dailyTradeActivities, type DailyTradeActivity } from './daily-trades'
import { foldTransactionsAt, positionKey, roundMoney } from './ledger'
import { mergePositionsByAsset } from './merge'
import { attributionDateKey, exchangeDateForAttribution, portfolioDayOffset } from './portfolio-day'
import { assetTracksGoldBenchmark } from '../market/gold'
import { strategyName } from './strategy-allocation'
import { dateKeyAt } from './watch-market'
import type { AssetInfo } from './types'

export type StrategyDayStatus = 'market' | 'nav' | 'estimate' | 'simulated' | 'cash' | 'manual' | 'waiting-nav' | 'missing' | 'next-session'

export interface StrategyDayHolding {
  id: string
  name: string
  symbol: string
  value: number
  pnl: number | null
  pct: number | null
  status: StrategyDayStatus
  closed: boolean
}

export interface StrategyDayGroup {
  name: string
  value: number
  weight: number
  pnl: number | null
  pct: number | null
  partial: boolean
  estimated: boolean
  simulated: boolean
  holdings: StrategyDayHolding[]
}

type DayQuote = Pick<EngineQuote, 'priceCny' | 'prevCloseCny' | 'tradingDate' | 'asOf' | 'kind' | 'source'>

interface StrategyPosition {
  asset: AssetInfo
  group: string
  currentQty: number
  currentValue: number
  referencePrice: number | null
  dayQty: number
  dailyActivity?: Omit<DailyTradeActivity, 'trades'>
  quote?: DayQuote
}

export interface StrategyDayInput {
  date: string
  positions: StrategyPosition[]
}

export function prepareStrategyDay(
  state: Pick<EngineState, 'assets' | 'valued' | 'ledgerTxs' | 'currencyRates'>,
  names: ReadonlyMap<string, string>,
  quotes: ReadonlyMap<string, EngineQuote>,
  now: Date,
): StrategyDayInput {
  const date = dateKeyAt(now)
  const assets = new Map(state.assets.filter(isInvestableAsset).map((asset) => [asset.id, asset]))
  const dates = new Map([...assets.values()].map((asset) => [asset.symbol, exchangeDateForAttribution(asset, date)]))
  const activities = dailyTradeActivities(state.ledgerTxs, assets, (symbol) => dates.get(symbol),
    (currency) => state.currencyRates[currency as keyof typeof state.currencyRates] ?? 1, now)
  const usDayEnd = Date.parse(exchangeTimeToIso(`${date}T00:00:00`, 'US')!) - 1
  const usQuantities = new Map<string, number>()
  if (now.getTime() > usDayEnd) {
    const usLedger = state.ledgerTxs.filter((tx) => {
      const asset = assets.get(tx.assetId)
      return asset && portfolioDayOffset(asset) === 1
    })
    for (const { assetId, quantity } of foldTransactionsAt(usLedger, new Date(usDayEnd))) {
      usQuantities.set(assetId, (usQuantities.get(assetId) ?? 0) + quantity)
    }
  }

  const positions = mergePositionsByAsset(state.valued
    .filter((position) => assets.has(position.assetId))
    .map((position) => ({
      ...position,
      dailyActivity: activities.get(positionKey(position.accountId, position.assetId)),
    }))).flatMap((position) => {
    const { asset, investable, dailyActivity } = position
    const usSessionEnded = now.getTime() > usDayEnd && portfolioDayOffset(asset) === 1
    const dayQty = usSessionEnded ? usQuantities.get(asset.id) ?? 0 : position.quantity
    if (Math.abs(position.quantity) <= 1e-9 && investable <= 0 && Math.abs(dayQty) <= 1e-9 && !dailyActivity) return []
    return [{
      asset,
      group: strategyName(names.get(asset.id)),
      currentQty: position.quantity,
      currentValue: investable,
      referencePrice: position.price,
      dayQty,
      dailyActivity: dailyActivity ? {
        tradingDate: dailyActivity.tradingDate,
        quantityDelta: dailyActivity.quantityDelta,
        cashFlowCny: dailyActivity.cashFlowCny,
      } : undefined,
      quote: quotes.get(asset.symbol),
    }]
  })
  return { date, positions }
}

export function buildStrategyDayGroups(
  { date, positions }: StrategyDayInput,
  liveQuotes: ReadonlyMap<string, DayQuote>,
  dayQuotes: ReadonlyMap<string, DayQuote>,
  now: Date,
) {
  const members = new Map<string, { holding: StrategyDayHolding; dayValueCny: number; previousValueCny: number | null }[]>()
  let updatedAt: string | null = null

  for (const position of positions) {
    const { asset, currentQty, dayQty: quantity, dailyActivity } = position
    const live = liveQuotes.get(asset.symbol)
    const candidate = dayQuotes.get(asset.symbol)
    const seeded = position.quote
    const hasLiveDayPrice = candidate && candidate.priceCny > 0 && candidate.prevCloseCny > 0
      && attributionDateKey(asset, candidate.tradingDate) === date
    const seedHasOfficialNav = seeded && attributionDateKey(asset, seeded.tradingDate) === date
      && (seeded.kind === 'OFFICIAL_NAV' || seeded.source.startsWith('PERSISTED:'))
    const preferLive = hasLiveDayPrice && (asset.cls !== 'FUND' || !seedHasOfficialNav || candidate.kind === 'OFFICIAL_NAV')
    const quoteForDay = preferLive ? candidate : seeded
    const currentQuote = asset.cls === 'FUND' && live?.tradingDate === quoteForDay?.tradingDate ? quoteForDay : live
    const tracksGold = assetTracksGoldBenchmark(asset) && Math.abs(quantity) > 1e-9
    const investable = currentQuote && currentQuote.priceCny > 0 && asset.cls !== 'CASH' && (!asset.manual || tracksGold)
      ? currentQty * currentQuote.priceCny : position.currentValue
    const current = Math.abs(currentQty) > 1e-9 || investable > 0
    const dayHeld = Math.abs(quantity) > 1e-9 || Boolean(dailyActivity) || (asset.manual && investable > 0)
    const quote = dayHeld && quoteForDay && quoteForDay.priceCny > 0
      && attributionDateKey(asset, quoteForDay.tradingDate) === date ? quoteForDay : null
    const valuation = dailyQuoteValuation({
      quantity, dailyActivity, quote: quote ? {
        price: quote.priceCny,
        prevClose: quote.prevCloseCny > 0 ? quote.prevCloseCny : null,
        tradingDate: quote.tradingDate,
      } : null,
      fallbackValueCny: dayHeld ? (quantity === currentQty ? investable : quantity * (position.referencePrice ?? 0)) : 0,
      asset, now,
    })
    const cash = asset.cls === 'CASH'
    const previousValueCny = cash && asset.currency === 'CNY' ? valuation.currentValueCny : valuation.previousValueCny
    const pnl = previousValueCny == null ? null : roundMoney(valuation.currentValueCny - previousValueCny)
    let status: StrategyDayStatus
    if (cash) status = 'cash'
    else if (asset.manual && !tracksGold) status = 'manual'
    else if (!dayHeld) status = 'next-session'
    else if (pnl == null) status = asset.cls === 'FUND' ? 'waiting-nav' : 'missing'
    else if (quote?.kind === 'SIMULATED') status = 'simulated'
    else if (asset.cls !== 'FUND') status = 'market'
    else status = quote?.kind === 'OFFICIAL_NAV' || quote?.source.startsWith('PERSISTED:') ? 'nav' : 'estimate'

    if (quote && !quote.source.startsWith('PERSISTED:') && Number.isFinite(Date.parse(quote.asOf))
      && (updatedAt == null || Date.parse(quote.asOf) > Date.parse(updatedAt))) updatedAt = quote.asOf

    const name = position.group
    const group = members.get(name) ?? []
    group.push({
      holding: {
        id: asset.id, name: asset.name, symbol: asset.symbol, value: Math.max(0, investable),
        pnl,
        pct: pnl != null && previousValueCny != null && previousValueCny > 0 ? pnl / previousValueCny : null,
        status, closed: !current,
      },
      dayValueCny: valuation.currentValueCny,
      previousValueCny,
    })
    members.set(name, group)
  }

  const groups: StrategyDayGroup[] = [...members.entries()].map(([name, items]) => {
    const holdings = items.map((item) => item.holding)
    const summary = summarizeDailyPortfolio(items.map(({ dayValueCny, previousValueCny, holding }) => ({
      currentValueCny: dayValueCny,
      // 用分位损益汇总，使组金额与明细逐项对账。
      previousValueCny: holding.pnl == null ? previousValueCny : dayValueCny - holding.pnl,
    })), 0)
    const partial = holdings.some(({ status }) => status === 'waiting-nav' || status === 'missing' || status === 'manual')
    const observed = holdings.some(({ status, pnl }) => pnl != null && status !== 'cash')
      || (!partial && holdings.some(({ pnl }) => pnl != null))
    return {
      name,
      value: roundMoney(holdings.reduce((sum, holding) => sum + holding.value, 0)),
      weight: 0,
      pnl: observed ? roundMoney(summary.pnlCny) : null,
      pct: observed ? summary.pnlPct : null,
      partial,
      estimated: holdings.some(({ status }) => status === 'estimate'),
      simulated: holdings.some(({ status }) => status === 'simulated'),
      holdings: holdings.sort((a, b) =>
        (b.pnl == null ? -1 : Math.abs(b.pnl)) - (a.pnl == null ? -1 : Math.abs(a.pnl))
        || b.value - a.value || a.name.localeCompare(b.name, 'zh-CN')),
    }
  }).sort((a, b) => b.value - a.value || a.name.localeCompare(b.name, 'zh-CN'))
  const total = roundMoney(groups.reduce((sum, group) => sum + group.value, 0))
  for (const group of groups) group.weight = total > 0 ? group.value / total : 0
  return { date, updatedAt, groups, total }
}
