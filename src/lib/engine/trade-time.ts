import { parseSymbol } from '../market/symbols'
import { exchangeTimeToIso } from '../market/quote-time'

export function isAShareAsset(asset: { symbol: string; cls: string }): boolean {
  return (asset.cls === 'STOCK' || asset.cls === 'ETF')
    && parseSymbol(asset.symbol, 'EXCHANGE').market === 'CN_A'
}

export function isUSShareAsset(asset: { symbol: string; cls: string }): boolean {
  return (asset.cls === 'STOCK' || asset.cls === 'ETF')
    && parseSymbol(asset.symbol, 'EXCHANGE').market === 'US'
}

/** 日期录入的产品默认时刻，不代表券商确认的真实成交时间。 */
export function defaultTransactionDate(date: string, asset?: { symbol: string; cls: string }): Date {
  if (asset?.cls === 'FUND') return new Date(`${date}T12:00:00+08:00`)
  if (asset && isUSShareAsset(asset)) return new Date(exchangeTimeToIso(`${date}T12:00:00`, 'US') ?? NaN)
  return asset && isAShareAsset(asset)
    ? new Date(`${date}T10:00:00+08:00`)
    : new Date(`${date}T12:00:00`)
}
