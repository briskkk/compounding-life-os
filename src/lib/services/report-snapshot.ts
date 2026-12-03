import { isInvestableAsset } from '@/lib/asset-classification'
import { prisma } from '@/lib/db'
import { transactionTradingDate } from '@/lib/engine/daily-trades'
import { foldTransactionsAt, pendingFundPurchasesAt, pendingSettlementsAt, type LedgerTx } from '@/lib/engine/ledger'
import { portfolioDayOffset } from '@/lib/engine/portfolio-day'
import { tradingMarketClosed } from '@/lib/engine/trading-day'
import { dateKeyAt } from '@/lib/engine/watch-market'
import { fundNavDayRange } from '@/lib/market/fund-nav'
import { assetTracksGoldBenchmark, goldUsesMarketQuote, marketPriceSymbol, priceLookupSymbols } from '@/lib/market/gold'
import { exchangeTimeToIso } from '@/lib/market/quote-time'
import { loadEngineState } from '@/lib/queries'
import type { FamilyCtx } from '@/lib/scoped'
import { loadReportSnapshotMinutes } from './report-snapshot-minutes'

const DAY = 86_400_000
type Balance = { amount: number; currency: string }
const amountUsed = (tx: LedgerTx) => ({
  type: tx.type,
  amount: tx.amount,
  quantity: tx.quantity,
  price: tx.price,
  fee: tx.fee,
  pending: tx.navSource === 'PENDING',
})

function dayStart(day: string, us: boolean): Date {
  return new Date(exchangeTimeToIso(`${day}T00:00:00`, us ? 'US' : 'CN_A')!)
}

function shiftDay(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10)
}

/** Manual jewelry stays off the quote path. Grams of benchmark gold use Au99.99 even when manual is still set. */
function snapshotSessionUsesQuote(
  asset: { cls: string; symbol: string; manual: boolean },
  startQty: number,
  endQty: number,
  trades: LedgerTx[],
): boolean {
  if (!asset.manual) return true
  if (goldUsesMarketQuote(asset, startQty) || goldUsesMarketQuote(asset, endQty)) return true
  return assetTracksGoldBenchmark(asset) && trades.some((trade) =>
    (trade.type === 'BUY' || trade.type === 'SELL') && Math.abs(trade.quantity ?? 0) > 1e-9)
}

/** On-demand input snapshot. Keep both adjacent US sessions so the client can select its own basis. */
export async function loadDesktopReportSnapshot(ctx: FamilyCtx, date: string) {
  const window = fundNavDayRange(date)!
  const state = await loadEngineState(ctx)
  const now = new Date()
  const opening = new Date(window.from.getTime() - 1)
  const assets = new Map(state.assets.filter(isInvestableAsset).map((asset) => [asset.id, asset]))
  const ledger = state.ledgerTxs.filter((tx) => !tx.voidedAt && tx.occurredAt <= now)
  const priceFrom = new Date(window.from.getTime() - 35 * DAY)
  const [bars, rates] = await Promise.all([
    prisma.priceBar.findMany({
      where: { symbol: { in: priceLookupSymbols([...assets.values()]) },
        date: { gte: priceFrom, lt: window.to }, source: { not: 'SIMULATED' } },
      select: { symbol: true, date: true, close: true },
      orderBy: { date: 'asc' },
    }),
    prisma.rateBar.findMany({
      where: { date: { gte: priceFrom, lt: window.to }, pair: { in: ['USDCNY', 'HKDCNY'] } },
      select: { pair: true, date: true, rate: true }, orderBy: { date: 'desc' },
    }),
  ])
  const prices = new Map<string, Map<string, number>>()
  for (const bar of bars) {
    const close = Number(bar.close)
    if (!(close > 0)) continue
    const rows = prices.get(bar.symbol) ?? new Map<string, number>()
    rows.set(dateKeyAt(bar.date), close)
    prices.set(bar.symbol, rows)
  }

  const capital: Balance[] = []
  for (const position of foldTransactionsAt(ledger, opening)) {
    const asset = assets.get(position.assetId)
    if (asset?.cls === 'CASH') capital.push({ amount: position.quantity, currency: asset.currency })
    // Quoted gold is revalued from the session. Adding its manual total would count the same market value twice.
    else if (asset?.manual && position.manualValue != null && !goldUsesMarketQuote(asset, position.quantity)) {
      capital.push({ amount: position.manualValue, currency: asset.currency })
    }
  }
  // Use original order and cash-settlement timestamps for opening in-transit balances.
  const pendingSales = pendingSettlementsAt(state.ledgerTxs, opening, true)
    .filter((sale) => sale.sellAssetId && assets.has(sale.sellAssetId))
  for (const item of [...pendingFundPurchasesAt(ledger, opening, true), ...pendingSales]) {
    capital.push({ amount: item.amount, currency: item.currency })
  }

  const byAsset = new Map<string, LedgerTx[]>()
  for (const tx of ledger) {
    if (!assets.has(tx.assetId)) continue
    const rows = byAsset.get(tx.assetId) ?? []
    rows.push(tx)
    byAsset.set(tx.assetId, rows)
  }
  const today = dateKeyAt(now)
  const previous = shiftDay(date, -1)
  const selectedAssets = []
  for (const asset of assets.values()) {
    if (asset.cls === 'CASH') continue
    const us = portfolioDayOffset(asset) === 1
    const rows = byAsset.get(asset.id) ?? []
    const active = rows.filter((tx) => !tx.internal && !tx.settleOfId)
    const timeZone = us ? 'America/New_York' : 'Asia/Shanghai'
    const operations = active.filter((tx) => (tx.type === 'BUY' || tx.type === 'SELL')
      && (dateKeyAt(tx.occurredAt) === date || dateKeyAt(tx.occurredAt, timeZone) === date))
      .map((tx) => ({
        ...amountUsed(tx), t: tx.occurredAt.getTime(),
        beijingDay: dateKeyAt(tx.occurredAt), exchangeDay: dateKeyAt(tx.occurredAt, timeZone),
      }))

    // For funds, actual confirmed shares enter the valuation on the NAV date.
    const valuationLedger = asset.cls === 'FUND' ? rows
      .filter((tx) => tx.navSource !== 'PENDING')
      .map((tx) => (tx.navDate && (tx.type === 'BUY' || tx.type === 'SELL')) ? { ...tx, occurredAt: tx.navDate } : tx) : rows
    const days = us ? [previous, date] : [date]
    const sessions = (asset.manual && !assetTracksGoldBenchmark(asset) ? [] : days).flatMap((day) => {
      const start = dayStart(day, us)
      const end = Math.min(dayStart(shiftDay(day, 1), us).getTime() - 1, now.getTime())
      const startQty = foldTransactionsAt(valuationLedger, new Date(start.getTime() - 1)).reduce((sum, pos) => sum + pos.quantity, 0)
      const endQty = foldTransactionsAt(valuationLedger, new Date(end)).reduce((sum, pos) => sum + pos.quantity, 0)
      const events = active.filter((tx) => tx.navSource !== 'PENDING' && transactionTradingDate(tx, asset) === day)
      const trades = events.filter((tx) => ['BUY', 'SELL', 'DIVIDEND', 'INTEREST', 'FEE'].includes(tx.type))
      if (!snapshotSessionUsesQuote(asset, startQty, endQty, trades)) return []
      if (Math.abs(startQty) < 1e-9 && Math.abs(endQty) < 1e-9 && trades.length === 0) return []
      const stored = prices.get(marketPriceSymbol(asset))
      const previousClose = [...(stored ?? [])].reverse().find(([key]) => key < day)?.[1] ?? null
      const live = state.quotes.get(asset.symbol)
      const exactLive = live?.tradingDate === day && live.kind !== 'SIMULATED' && !live.source.startsWith('PERSISTED:')
        && (day === dateKeyAt(now, timeZone) || (asset.cls === 'FUND' && live.kind === 'OFFICIAL_NAV')) ? live : null
      const close = exactLive?.price ?? stored?.get(day) ?? null
      return [{
        day, startQty, endQty, close, previousClose: exactLive?.prevClose ?? previousClose,
        closed: tradingMarketClosed(asset, day),
        // Quantity-changing corporate actions and transfers need documented adjustment prices.
        unpricedEvent: events.some((tx) => ['TRANSFER_IN', 'TRANSFER_OUT', 'SHARE_ADJUSTMENT'].includes(tx.type)),
        trades: trades.map((trade) => ({ ...amountUsed(trade), t: trade.occurredAt.getTime() })),
      }]
    })
    if (operations.length > 0 || sessions.length > 0) {
      selectedAssets.push({
        id: asset.id, symbol: asset.symbol, priceSymbol: marketPriceSymbol(asset), name: asset.name,
        currency: asset.currency, us, fund: asset.cls === 'FUND', operations, sessions,
      })
    }
  }
  const requests = selectedAssets.flatMap(({ id, priceSymbol, fund, us, sessions }) => {
    const days = new Set(sessions.filter((session) =>
      session.close != null && session.previousClose != null && !session.unpricedEvent
      // Recent minute providers expose rolling sessions; fund estimates can be older.
      && (fund || dayStart(session.day, us).getTime() >= now.getTime() - 30 * DAY),
    ).map((session) => session.day))
    return days.size ? [{ id, symbol: priceSymbol, fund, us, days }] : []
  })
  const minutes = await loadReportSnapshotMinutes(requests, window, now)
  return {
    date, syncedAt: now.toISOString(), capital,
    assets: selectedAssets.map(({ symbol, priceSymbol, sessions, ...asset }) => ({
      ...asset,
      sessions: sessions.map((session) => ({
        ...session, minutes: minutes.get(asset.id)?.get(session.day) ?? [],
      })),
    })),
    rates: {
      CNY: 1,
      USD: date === today ? state.currencyRates.USD : Number(rates.find((rate) => rate.pair === 'USDCNY')?.rate) || null,
      HKD: date === today ? state.currencyRates.HKD : Number(rates.find((rate) => rate.pair === 'HKDCNY')?.rate) || null,
    },
  }
}
