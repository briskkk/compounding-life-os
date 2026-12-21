import { createHistoricalValuationReplay, pendingFundPurchaseCandidates, type LedgerTx, type PositionForValuation } from './ledger'
import { beijingDayEnd, dateKeyAt } from './watch-market'
import type { AssetInfo } from './types'
import type { ValuationGap, ValuationStatus } from './valuation-status'
import { tradingDayCutoff, tradingDayKey, tradingMarketClosed } from './trading-day'
import { goldUsesMarketQuote } from '../market/gold'
import { recordedFundRedemptionAmount } from './transaction-payment'

const DAY = 86400000
const MAX_SUPPORTED_DAYS = 36525

export interface AssetNavPoint {
  date: string
  nav: number
  source?: string
  valuationStatus?: ValuationStatus
}

export interface AssetPerformancePoint {
  date: string
  netWorth: number
  contributions: number
  quantity: number
  nav: number | null
  valuationStatus: ValuationStatus
  valuationCoverage: number | null
  latestValuationDate: string | null
  valuationGaps: ValuationGap[]
}

export type AssetCurrencyRate = number | ((date: Date) => number)

function currencyRateAt(rate: AssetCurrencyRate, date: Date): number {
  return typeof rate === 'function' ? rate(date) : rate
}

/**
 * 行情时间统一归属到北京时间自然估值日，避免基金本地零点被 UTC 截成前一天。
 * `offsetDays` 为北京归属偏移（美股 +1，见 ADR-027）：美东 D 日的日线进入北京 D+1 格。
 */
export function toAssetNavPoint(
  date: Date,
  nav: number,
  source?: string,
  valuationStatus?: ValuationStatus,
  offsetDays = 0,
): AssetNavPoint {
  const key = dateKeyAt(date)
  return {
    date: offsetDays === 0 ? key : shiftDateKey(key, offsetDays),
    nav,
    source,
    valuationStatus,
  }
}

function utcDate(key: string): Date {
  return new Date(`${key}T00:00:00Z`)
}

function shiftDateKey(key: string, days: number): string {
  const date = utcDate(key)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

function transactionFlow(
  tx: LedgerTx,
  nav: number | null,
  rate: number,
  assetClass: AssetInfo['cls'],
): number {
  if (tx.voidedAt || (tx.type === 'SELL' && tx.navSource === 'PENDING')) return 0
  const quantity = tx.quantity ?? 0
  const gross = (recordedFundRedemptionAmount(tx, assetClass) ?? (tx.amount > 0 ? tx.amount : quantity * (tx.price ?? nav ?? 0))) * rate
  const fee = tx.fee * rate

  if (tx.type === 'BUY') return gross + fee
  if (tx.type === 'SELL') return -(gross - fee)
  if (tx.type === 'DEPOSIT') return gross
  if (tx.type === 'WITHDRAW') return -gross
  if (tx.type === 'TRANSFER_IN') return gross
  if (tx.type === 'TRANSFER_OUT') return -gross
  if (tx.type === 'DIVIDEND' || tx.type === 'INTEREST') {
    // 现金利息会直接增加现金余额，不是从该资产转出的资金流；其他资产的
    // 分红不留在资产市值内，因此视作转出，才能计入单资产总回报。
    return assetClass === 'CASH' ? 0 : -(gross - fee)
  }
  if (tx.type === 'FEE') return gross
  return 0
}

/**
 * 从单资产流水回放每日持仓，并以历史净值/价格计算每日市值与累计资金流。
 * 资金流用于 TWR：买入/转入为正，卖出/转出/分红为负，费用为正。
 */
export function buildAssetPerformanceSeries({
  asset,
  transactions,
  prices,
  to = new Date(),
  currencyRate = 1,
  currencyRateChanged,
  basis = 'beijing',
}: {
  asset: AssetInfo
  transactions: LedgerTx[]
  prices: AssetNavPoint[]
  to?: Date
  currencyRate?: AssetCurrencyRate
  currencyRateChanged?: (date: Date) => boolean
  basis?: 'beijing' | 'market'
}): AssetPerformancePoint[] {
  const market = basis === 'market'
  const txDay = (date: Date) => market ? tradingDayKey(date.getTime()) : dateKeyAt(date)
  const txs = transactions
    .filter((tx) => tx.assetId === asset.id && !tx.voidedAt)
    .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime())
  if (txs.length === 0) return []

  const endKey = dateKeyAt(to)
  const earliestKey = txDay(txs[0].occurredAt)
  const startKey = shiftDateKey(earliestKey, -1)
  const totalDays = Math.round((utcDate(endKey).getTime() - utcDate(startKey).getTime()) / DAY) + 1
  if (totalDays <= 0) return []
  if (totalDays > MAX_SUPPORTED_DAYS) {
    throw new Error(`资产历史区间超过 ${MAX_SUPPORTED_DAYS} 天，请检查流水日期是否异常`)
  }

  const sortedPrices = [...prices]
    .filter((point) => Number.isFinite(point.nav) && point.date <= endKey)
    .sort((a, b) => a.date.localeCompare(b.date))
  const transactionsByDate = new Map<string, LedgerTx[]>()
  for (const tx of txs) {
    const key = txDay(tx.occurredAt)
    const sameDay = transactionsByDate.get(key) ?? []
    sameDay.push(tx)
    transactionsByDate.set(key, sameDay)
  }

  let priceIndex = 0
  let lastMarketNav: number | null = null
  let lastMarketDate: string | null = null
  let lastPriceStatus: ValuationStatus | undefined
  let previousCurrencyRate: number | null = null
  let cumulativeFlow = 0
  const valuationPositionsAt = createHistoricalValuationReplay(txs)
  const purchases = asset.cls === 'FUND' ? pendingFundPurchaseCandidates(txs) : []
  let positions: PositionForValuation[] = []
  let activePendingPurchases: typeof purchases = []
  let pendingFundAmount = 0
  const result: AssetPerformancePoint[] = []

  for (let index = 0; index < totalDays; index++) {
    const date = shiftDateKey(startKey, index)
    const replayDate = utcDate(date)
    const dailyTxs = transactionsByDate.get(date) ?? []
    // 持仓只会在流水日变化。无流水日复用上一日的账本折叠结果，
    // 但价格、汇率和估值状态仍逐日计算，不改变收益观测口径。
    if (index === 0 || dailyTxs.length > 0) {
      const cutoff = market ? tradingDayCutoff(date) : beijingDayEnd(replayDate)
      positions = valuationPositionsAt(cutoff)
      activePendingPurchases = purchases.filter((purchase) => purchase.orderedAt <= cutoff)
      pendingFundAmount = activePendingPurchases.reduce((sum, purchase) => sum + purchase.amount, 0)
    }
    while (priceIndex < sortedPrices.length && sortedPrices[priceIndex].date <= date) {
      lastMarketNav = sortedPrices[priceIndex].nav
      lastMarketDate = sortedPrices[priceIndex].date
      lastPriceStatus = sortedPrices[priceIndex].valuationStatus
      priceIndex += 1
    }

    const dailyRate = currencyRateAt(currencyRate, replayDate)
    const quantity = positions.reduce((sum, position) => sum + position.quantity, 0)
    const costBasis = positions.reduce((sum, position) => sum + position.costBasis, 0)
    const quoteGold = goldUsesMarketQuote(asset, quantity)
    const marketGold = quoteGold && lastMarketNav != null
    let nav: number | null = null
    let netWorth = 0

    if (asset.cls === 'CASH') {
      nav = 1
      netWorth = quantity * dailyRate
    } else if (marketGold && lastMarketNav != null) {
      nav = lastMarketNav
      netWorth = quantity * lastMarketNav * dailyRate
    } else if (asset.manual || asset.cls === 'REAL_ESTATE' || asset.cls === 'GOLD') {
      netWorth = positions.reduce(
        (sum, position) => sum + (position.manualValue ?? position.costBasis * dailyRate),
        0,
      )
      nav = quantity > 0 ? netWorth / quantity / dailyRate : null
    } else if (lastMarketNav != null) {
      nav = lastMarketNav
      netWorth = quantity * nav * dailyRate
    } else {
      nav = quantity > 0 ? costBasis / quantity : null
      netWorth = costBasis * dailyRate
    }
    // 份额未知的基金申购已经划出现金，但不能伪造份额。
    // 把已知申购金额并入该基金的资产日序列，使资产归因与组合同样守恒。
    if (asset.cls === 'FUND') netWorth += pendingFundAmount * dailyRate

    for (const tx of dailyTxs) {
      cumulativeFlow += transactionFlow(
        tx,
        nav,
        currencyRateAt(currencyRate, tx.occurredAt),
        asset.cls,
      )
    }

    const hasReturnEvent = dailyTxs.some((tx) => ['DIVIDEND', 'INTEREST', 'FEE', 'VALUATION'].includes(tx.type))
    const hasCurrencyReturn = Math.abs(netWorth) >= 0.005 && (currencyRateChanged
      ? currencyRateChanged(replayDate)
      : previousCurrencyRate != null && Math.abs(dailyRate - previousCurrencyRate) >= 1e-12)
    const hasAssetFlow = dailyTxs.some((tx) => Math.abs(transactionFlow(
      tx,
      nav,
      currencyRateAt(currencyRate, tx.occurredAt),
      asset.cls,
    )) >= 0.005)
    const weekend = utcDate(date).getUTCDay() === 0 || utcDate(date).getUTCDay() === 6
    const hasFreshPrice = lastMarketDate === date
    const confirmedClosed = market ? tradingMarketClosed(asset, date) : weekend
    const latestManualValuation = positions.reduce<Date | null>(
      (latest, position) => position.lastValuationAt && (!latest || position.lastValuationAt > latest)
        ? position.lastValuationAt
        : latest,
      null,
    )
    // 与 snapshots.ts 对齐：成交净值日及之前（navDate >= date）待确认申购本身尚未产生新份额涨跌，
    // 只计入在途市值以保持守恒；跨过成交净值日（navDate < date）仍未确认才标作当日收益缺口。
    const hasPendingNavGap = activePendingPurchases.some((purchase) => dateKeyAt(purchase.navDate) < date)
    let valuationStatus: ValuationStatus
    if (asset.cls === 'CASH' || (!quoteGold && (asset.manual || asset.cls === 'REAL_ESTATE' || asset.cls === 'GOLD'))) {
      valuationStatus = hasReturnEvent || hasCurrencyReturn ? 'SETTLED' : hasAssetFlow ? 'FLOW_ONLY' : 'NO_UPDATE'
    } else if (hasFreshPrice) {
      valuationStatus = pendingFundAmount > 0 && Math.abs(quantity) <= 1e-9
        ? 'FLOW_ONLY'
        : hasPendingNavGap
          ? 'PARTIAL'
          : lastPriceStatus ?? 'SETTLED'
    } else if (hasReturnEvent || hasCurrencyReturn) {
      valuationStatus = market && confirmedClosed && lastMarketNav != null ? 'SETTLED' : 'PARTIAL'
    } else if (hasAssetFlow) {
      valuationStatus = 'FLOW_ONLY'
    } else if (confirmedClosed) {
      valuationStatus = 'CLOSED'
    } else {
      valuationStatus = 'NO_UPDATE'
    }
    const valuationGaps: ValuationGap[] = (!hasFreshPrice || hasPendingNavGap)
      && (quoteGold || (!asset.manual && asset.cls !== 'CASH' && asset.cls !== 'REAL_ESTATE' && asset.cls !== 'GOLD'))
      ? [{
          symbol: asset.symbol,
          name: asset.name,
          valuationDate: lastMarketDate,
          valueCny: Math.round(netWorth),
          reason: lastMarketNav == null ? 'NO_PRICE' : valuationStatus === 'CLOSED' ? 'MARKET_CLOSED' : 'PENDING',
        }]
      : []

    result.push({
      date,
      netWorth,
      contributions: cumulativeFlow,
      quantity,
      nav,
      valuationStatus,
      valuationCoverage: hasFreshPrice && (!market || Math.abs(netWorth) > 0.005 || hasAssetFlow || hasReturnEvent) ? 1 : 0,
      latestValuationDate: !quoteGold && (asset.manual || asset.cls === 'GOLD') && latestManualValuation
        ? dateKeyAt(latestManualValuation)
        : lastMarketDate,
      valuationGaps,
    })
    previousCurrencyRate = dailyRate
  }

  return result
}
