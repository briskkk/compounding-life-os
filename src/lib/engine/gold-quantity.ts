import type { LedgerTx } from './ledger'

const QUANTITY_EPSILON = 1e-6

export interface GoldGramSuggestion {
  grams: number
  /** 买入金额减卖出金额；只在用户确认克数来自这些流水时才能补记成本。 */
  costAmount: number
}

export interface GoldGramAssessment {
  ledgerGrams: number
  reliable: boolean
  /** 数量字段缺失时，由成交金额 ÷ 单价得出的待确认克数。估值不得直接采用。 */
  suggestion: GoldGramSuggestion | null
}

function signedQuantity(type: string, quantity: number): number | null {
  if (type === 'BUY' || type === 'TRANSFER_IN') return quantity
  if (type === 'SELL' || type === 'TRANSFER_OUT') return -quantity
  if (type === 'SHARE_ADJUSTMENT') return quantity
  return null
}

/**
 * 判断黄金克数是否已经写在账本数量里。
 * 只有总市值、没有数量时，不从估值金额或现价反推克数。
 */
export function assessGoldGrams(txs: LedgerTx[], assetId: string): GoldGramAssessment {
  let ledgerGrams = 0
  let impliedGrams = 0
  let impliedCost = 0
  let sawImplied = false
  for (const tx of txs) {
    if (tx.assetId !== assetId || tx.voidedAt) continue
    const quantity = tx.quantity ?? 0
    if (Math.abs(quantity) > QUANTITY_EPSILON) {
      const signed = signedQuantity(tx.type, quantity)
      if (signed != null) ledgerGrams += signed
      continue
    }
    if ((tx.type === 'BUY' || tx.type === 'SELL') && tx.price != null && tx.price > 0 && tx.amount > 0) {
      const grams = tx.amount / tx.price
      impliedGrams += tx.type === 'BUY' ? grams : -grams
      impliedCost += tx.type === 'BUY' ? tx.amount : -tx.amount
      sawImplied = true
    }
  }
  const reliable = Math.abs(ledgerGrams) > QUANTITY_EPSILON
  return {
    ledgerGrams,
    reliable,
    suggestion: !reliable && sawImplied && impliedGrams > QUANTITY_EPSILON
      ? { grams: impliedGrams, costAmount: Math.max(0, impliedCost) }
      : null,
  }
}
