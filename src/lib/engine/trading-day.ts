import { parseSymbol } from '@/lib/market/symbols'
import { isChinaFundTradingDay } from './china-trading-calendar'
import type { LedgerTx } from './ledger'
import { portfolioDayOffset } from './portfolio-day'
import type { AssetInfo } from './types'
import { dateKeyAt } from './watch-market'
import { assetTracksGoldBenchmark } from '@/lib/market/gold'
import { sgeSessionDate } from './sge-session'
import { publishedExchangeClosure } from './exchange-calendar'
import { defaultTransactionDate, isAShareAsset, isUSShareAsset } from './trade-time'

export const REPORT_DAY_MS = 86_400_000

export function tradingDayStamp(day: string): number {
  return Date.parse(`${day}T00:00:00Z`)
}

export function tradingDayKey(stamp: number): string {
  return new Date(stamp).toISOString().slice(0, 10)
}

export function tradingDayCutoff(day: string): Date {
  return new Date(tradingDayStamp(day) + REPORT_DAY_MS - 1)
}

type DatedTx = Pick<LedgerTx, 'type' | 'occurredAt' | 'navDate' | 'navSource'>

export function tradingDayTransactionIsVisible(
  tx: DatedTx,
  asset: Pick<AssetInfo, 'symbol' | 'cls'>,
  now: Date,
): boolean {
  if (tx.occurredAt <= now) return true
  if (tx.type !== 'BUY' && tx.type !== 'SELL') return false
  const us = isUSShareAsset(asset)
  if (!us && !isAShareAsset(asset) && asset.cls !== 'FUND') return false
  const zone = us ? 'America/New_York' : 'Asia/Shanghai'
  const day = dateKeyAt(now, zone)
  // A date-only trade is recorded as already made. The default hour is a ledger placeholder.
  return tx.occurredAt.getTime() === defaultTransactionDate(day, asset).getTime()
}

export function tradingDayOf(
  tx: DatedTx,
  asset: Pick<AssetInfo, 'symbol' | 'cls' | 'manual'>,
  parent?: { tx: DatedTx; asset: Pick<AssetInfo, 'symbol' | 'cls' | 'manual'> },
): string {
  if (parent && tx.occurredAt.getTime() === parent.tx.occurredAt.getTime()) {
    return tradingDayOf(parent.tx, parent.asset)
  }
  if (asset.cls === 'FUND' && tx.navDate && tx.navSource !== 'PENDING' && (tx.type === 'BUY' || tx.type === 'SELL')) {
    return dateKeyAt(tx.navDate)
  }
  if (assetTracksGoldBenchmark(asset) && ['BUY', 'SELL', 'DIVIDEND', 'INTEREST', 'FEE'].includes(tx.type)) {
    return sgeSessionDate(tx.occurredAt) ?? dateKeyAt(tx.occurredAt)
  }
  return dateKeyAt(tx.occurredAt, !asset.manual && portfolioDayOffset(asset) === 1 ? 'America/New_York' : 'Asia/Shanghai')
}

/** Read-only dates for replay. Keep original order within each reporting day. */
export function tradingDayLedger(txs: LedgerTx[], assets: AssetInfo[], now: Date): LedgerTx[] {
  const byAsset = new Map(assets.map((asset) => [asset.id, asset]))
  const byId = new Map(txs.filter((tx) => tx.id != null).map((tx) => [tx.id, tx]))
  const ordinal = new Map<string, number>()
  return [...txs].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || (a.id ?? '').localeCompare(b.id ?? '')).flatMap((tx) => {
    const asset = byAsset.get(tx.assetId)
    if (!asset || tx.voidedAt || tx.type === 'REVERSAL') return []
    const main = tx.settleOfId ? byId.get(tx.settleOfId) : undefined
    const mainAsset = main && byAsset.get(main.assetId)
    const mainVisible = main && mainAsset && !main.voidedAt && tradingDayTransactionIsVisible(main, mainAsset, now)
    // Future redemption cash legs are needed to derive receivables.
    if (!tradingDayTransactionIsVisible(tx, asset, now) && !(mainVisible
      && (main.type === 'SELL' || main.occurredAt.getTime() === tx.occurredAt.getTime()))) return []
    const day = tradingDayOf(tx, asset, main && mainAsset ? { tx: main, asset: mainAsset } : undefined)
    const index = ordinal.get(day) ?? 0
    ordinal.set(day, index + 1)
    return [{ ...tx, occurredAt: new Date(tradingDayStamp(day) + index) }]
  })
}

/** Missing prices in an uncovered weekday remain an estimation gap. */
export function tradingMarketClosed(asset: Pick<AssetInfo, 'symbol' | 'cls'>, day: string): boolean {
  const date = new Date(tradingDayStamp(day))
  const weekday = date.getUTCDay()
  if (weekday === 0 || weekday === 6) return true
  try {
    const market = parseSymbol(asset.symbol, asset.cls === 'FUND' ? 'FUND' : 'EXCHANGE').market
    return publishedExchangeClosure(market, day)
      || ((market === 'CN_A' || market === 'INDEX' || market === 'SGE' || asset.cls === 'FUND' || asset.cls === 'GOLD') && !isChinaFundTradingDay(date))
  } catch {
    return false
  }
}
