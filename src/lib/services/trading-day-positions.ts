import { dailyTradeActivities } from '@/lib/engine/daily-trades'
import { foldTransactionsAt, positionKey } from '@/lib/engine/ledger'
import { REPORT_DAY_MS, tradingDayCutoff, tradingDayStamp, tradingMarketClosed } from '@/lib/engine/trading-day'
import type { EngineState } from '@/lib/queries'
import { currentTradingDayReturn, loadTradingDayInputs } from './trading-day-performance'

export interface TradingDayPositionPnl {
  amount: number
  basis: number
}

export async function loadTradingDayPositions(
  state: EngineState,
  now: Date,
  existingInputs?: Awaited<ReturnType<typeof loadTradingDayInputs>>,
) {
  const inputs = existingInputs ?? await loadTradingDayInputs(state, now)
  const report = currentTradingDayReturn(inputs)
  const date = report?.date ?? null
  const byPosition = new Map<string, TradingDayPositionPnl>()
  const byAsset = new Map<string, TradingDayPositionPnl>()
  const byAccount = new Map<string, number>()
  if (!date) return { report, date, byPosition, byAsset, byAccount }

  const dayStamp = tradingDayStamp(date)
  const previous = new Date(dayStamp - REPORT_DAY_MS)
  const asOf = new Date(dayStamp)
  const closingCutoff = tradingDayCutoff(date)
  const opening = foldTransactionsAt(inputs.ledger, new Date(dayStamp - 1))
  const closing = foldTransactionsAt(inputs.ledger, closingCutoff)
  const positions = new Map([...opening, ...closing].map(({ accountId, assetId }) => [positionKey(accountId, assetId), { accountId, assetId }]))
  const openingQuantity = new Map(opening.map((p) => [positionKey(p.accountId, p.assetId), p.quantity]))
  const closingQuantity = new Map(closing.map((p) => [positionKey(p.accountId, p.assetId), p.quantity]))
  const sessionTxs = inputs.ledger.filter((tx) => tx.occurredAt >= asOf && tx.occurredAt <= closingCutoff)
  const txIds = new Set(sessionTxs.map((tx) => tx.id))
  const assets = new Map(inputs.assets.map((asset) => [asset.id, asset]))
  const activity = dailyTradeActivities(
    state.ledgerTxs.filter((tx) => txIds.has(tx.id)), assets, () => date,
    (currency) => inputs.rateAt(currency, asOf), now, date,
  )
  const transferred = new Map<string, number>()
  for (const tx of sessionTxs) {
    const key = positionKey(tx.accountId, tx.assetId)
    positions.set(key, { accountId: tx.accountId, assetId: tx.assetId })
    if (tx.type === 'TRANSFER_IN' || tx.type === 'TRANSFER_OUT') {
      const qty = (tx.quantity ?? 0) * (tx.type === 'TRANSFER_IN' ? 1 : -1)
      transferred.set(key, (transferred.get(key) ?? 0) + qty)
    }
  }

  for (const [key, { assetId, accountId }] of positions) {
    const asset = assets.get(assetId)
    if (!asset || asset.cls === 'CASH') continue
    const daily = activity.get(key)
    const before = openingQuantity.get(key) ?? 0
    const after = closingQuantity.get(key) ?? 0
    if (Math.abs(before) <= 1e-9 && Math.abs(after) <= 1e-9 && !daily) continue
    const next = inputs.observationAt(asset.symbol, asOf)
    const quote = state.quotes.get(asset.symbol)
    if (!next || (next.valuationDate !== date && !tradingMarketClosed(asset, date))) continue
    const previousPrice = inputs.observationAt(asset.symbol, previous)?.close
      ?? (next.live && quote?.tradingDate === date && quote.prevClose > 0 ? quote.prevClose : null)
    if (previousPrice == null) continue
    const close = next.close * inputs.rateAt(asset.currency, asOf)
    const basis = before * previousPrice * inputs.rateAt(asset.currency, previous) - (daily?.cashFlowCny ?? 0)
    // Account transfers enter at the session mark; the receiving account does not inherit the prior account's price move.
    const currentValue = after * close - (transferred.get(key) ?? 0) * close
    const mark = { amount: currentValue - basis, basis }
    byPosition.set(key, mark)
    const combined = byAsset.get(assetId) ?? { amount: 0, basis: 0 }
    combined.amount += mark.amount
    combined.basis += mark.basis
    byAsset.set(assetId, combined)
    byAccount.set(accountId, (byAccount.get(accountId) ?? 0) + mark.amount)
  }
  return { report, date, byPosition, byAsset, byAccount }
}
