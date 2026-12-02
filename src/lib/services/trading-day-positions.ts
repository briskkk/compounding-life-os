import { dailyTradeActivities } from '@/lib/engine/daily-trades'
import { foldTransactionsAt, positionKey, roundMoney } from '@/lib/engine/ledger'
import type { PerformanceCurvePoint } from '@/lib/engine/period-performance'
import { REPORT_DAY_MS, tradingDayCutoff, tradingDayStamp, tradingMarketClosed } from '@/lib/engine/trading-day'
import { goldUsesMarketQuote } from '@/lib/market/gold'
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
  selectedReport?: PerformanceCurvePoint | null,
) {
  const inputs = existingInputs ?? await loadTradingDayInputs(state, now)
  const report = selectedReport === undefined ? currentTradingDayReturn(inputs) : selectedReport
  const date = report?.date ?? null
  const byPosition = new Map<string, TradingDayPositionPnl>()
  const byAsset = new Map<string, TradingDayPositionPnl>()
  const byAccount = new Map<string, number>()
  const partialPositions = new Set<string>()
  const partialAssets = new Set<string>()
  const partialAccounts = new Set<string>()
  if (!date) return { report, date, byPosition, byAsset, byAccount, partialPositions, partialAssets, partialAccounts, accountResidual: null }

  const dayStamp = tradingDayStamp(date)
  const previous = new Date(dayStamp - REPORT_DAY_MS)
  const asOf = new Date(dayStamp)
  const closingCutoff = tradingDayCutoff(date)
  const opening = foldTransactionsAt(inputs.ledger, new Date(dayStamp - 1))
  const closing = foldTransactionsAt(inputs.ledger, closingCutoff)
  const positions = new Map([...opening, ...closing].map(({ accountId, assetId }) => [positionKey(accountId, assetId), { accountId, assetId }]))
  const openingByKey = new Map(opening.map((p) => [positionKey(p.accountId, p.assetId), p]))
  const closingByKey = new Map(closing.map((p) => [positionKey(p.accountId, p.assetId), p]))
  const sessionTxs = inputs.ledger.filter((tx) => tx.occurredAt >= asOf && tx.occurredAt <= closingCutoff)
  const txIds = new Set(sessionTxs.map((tx) => tx.id))
  const assets = new Map(inputs.assets.map((asset) => [asset.id, asset]))
  const activity = dailyTradeActivities(
    state.ledgerTxs.filter((tx) => txIds.has(tx.id)), assets, () => date,
    (currency) => inputs.rateAt(currency, asOf), now, date,
  )
  const transferred = new Map<string, number>()
  const cashPrincipal = new Map<string, number>()
  const transactionsById = new Map(inputs.ledger.map((tx) => [tx.id, tx]))
  for (const tx of sessionTxs) {
    const key = positionKey(tx.accountId, tx.assetId)
    positions.set(key, { accountId: tx.accountId, assetId: tx.assetId })
    if (assets.get(tx.assetId)?.cls === 'CASH' && (tx.type === 'DEPOSIT' || tx.type === 'WITHDRAW')) {
      // Stock settlement belongs to the stock's contribution. A leg of a cash event
      // (for example a fee charged to a linked cash account) belongs to cash itself.
      const parent = tx.settleOfId ? transactionsById.get(tx.settleOfId) : undefined
      if (parent?.assetClass !== 'CASH') {
        const amount = tx.type === 'DEPOSIT' ? tx.amount : -tx.amount
        cashPrincipal.set(key, (cashPrincipal.get(key) ?? 0) + amount)
      }
    }
    if (tx.type === 'TRANSFER_IN' || tx.type === 'TRANSFER_OUT') {
      const qty = (tx.quantity ?? 0) * (tx.type === 'TRANSFER_IN' ? 1 : -1)
      transferred.set(key, (transferred.get(key) ?? 0) + qty)
    }
  }

  for (const [key, { assetId, accountId }] of positions) {
    const asset = assets.get(assetId)
    if (!asset) continue
    const daily = activity.get(key)
    const start = openingByKey.get(key)
    const end = closingByKey.get(key)
    const before = start?.quantity ?? 0
    const after = end?.quantity ?? 0
    const transfer = transferred.get(key) ?? 0
    const previousRate = inputs.rateAt(asset.currency, previous)
    const rate = inputs.rateAt(asset.currency, asOf)
    let mark: TradingDayPositionPnl
    if (asset.cls === 'CASH') {
      const basis = before * previousRate + ((cashPrincipal.get(key) ?? 0) + transfer) * rate
      mark = { amount: roundMoney(after * rate - basis), basis }
    } else if (asset.cls === 'GOLD' && !goldUsesMarketQuote(asset, before) && !goldUsesMarketQuote(asset, after)) {
      const basis = (start?.manualValue ?? (start?.costBasis ?? 0) * previousRate) - (daily?.cashFlowCny ?? 0)
      const value = end?.manualValue ?? (end?.costBasis ?? 0) * rate
      mark = { amount: roundMoney(value - basis), basis }
    } else {
      if (Math.abs(before) <= 1e-9 && Math.abs(after) <= 1e-9 && !daily) continue
      const next = inputs.observationAt(asset.symbol, asOf)
      const quote = state.quotes.get(asset.symbol)
      const previousPrice = inputs.observationAt(asset.symbol, previous)?.close
        ?? (next?.live && quote?.tradingDate === date && quote.prevClose > 0 ? quote.prevClose : null)
      const needsPriceUpdate = next?.valuationDate !== date && !tradingMarketClosed(asset, date)
      const closeIsUsable = next != null && (!needsPriceUpdate || inputs.fxChangedAt(asset.currency, asOf))
      const needsOpeningPrice = Math.abs(before) > 1e-9
      const needsClosingPrice = Math.abs(after - transfer) > 1e-9
      const missingPrice = (needsOpeningPrice && previousPrice == null) || (needsClosingPrice && !closeIsUsable)
      if (missingPrice || (needsClosingPrice && needsPriceUpdate)) {
        partialPositions.add(key)
        partialAssets.add(assetId)
        partialAccounts.add(accountId)
      }
      if (missingPrice) continue
      const basis = before * (previousPrice ?? 0) * previousRate - (daily?.cashFlowCny ?? 0)
      // Account transfers enter at the session mark, leaving the price move with the sender.
      const currentValue = (after - transfer) * (next?.close ?? 0) * rate
      mark = { amount: roundMoney(currentValue - basis), basis }
    }
    byPosition.set(key, mark)
    const combined = byAsset.get(assetId) ?? { amount: 0, basis: 0 }
    combined.amount = roundMoney(combined.amount + mark.amount)
    combined.basis += mark.basis
    byAsset.set(assetId, combined)
    byAccount.set(accountId, roundMoney((byAccount.get(accountId) ?? 0) + mark.amount))
  }
  const attributed = [...byAccount.values()].reduce((sum, amount) => sum + amount, 0)
  const accountResidual = report?.dailyAmount == null ? null : roundMoney(report.dailyAmount - attributed)
  return { report, date, byPosition, byAsset, byAccount, partialPositions, partialAssets, partialAccounts, accountResidual }
}
