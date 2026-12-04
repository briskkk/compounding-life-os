import type { AssetClass, TxInput } from './types'

/** 正式基金赎回的成交额由平台到账金额和费用决定，官方净值仍作为独立证据。 */
export function recordedFundRedemptionAmount(tx: Pick<TxInput, 'type' | 'amount' | 'navSource'>, cls: AssetClass): number | null {
  return cls === 'FUND' && tx.type === 'SELL' && tx.navSource === 'OFFICIAL' ? tx.amount : null
}

/** 流水的含费收付口径；只是金额计算，不证明现金已联动或已到账。 */
export function transactionPayment(tx: Pick<TxInput, 'type' | 'amount' | 'fee' | 'voidedAt' | 'navSource'>): { label: string; amount: number } | null {
  if (tx.voidedAt || (tx.type === 'SELL' && tx.navSource === 'PENDING')) return null
  switch (tx.type) {
    case 'BUY':
      return { label: '买入支出', amount: tx.amount + tx.fee }
    case 'SELL':
      return { label: '卖出净额', amount: tx.amount - tx.fee }
    case 'DIVIDEND':
    case 'INTEREST':
      return { label: '收入净额', amount: tx.amount - tx.fee }
    default:
      return null
  }
}
