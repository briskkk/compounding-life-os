import { describe, expect, it } from 'vitest'
import { assessGoldGrams } from '@/lib/engine/gold-quantity'
import type { LedgerTx } from '@/lib/engine/ledger'
import { isInvestableAsset } from '@/lib/asset-classification'

function tx(partial: Partial<LedgerTx> & Pick<LedgerTx, 'type'>): LedgerTx {
  return {
    accountId: 'a',
    assetId: 'gold',
    quantity: null,
    price: null,
    amount: 0,
    fee: 0,
    occurredAt: new Date('2026-11-01T10:00:00+08:00'),
    assetClass: 'GOLD',
    ...partial,
  }
}

describe('黄金克数', () => {
  it('买卖数量已经构成可靠克数', () => {
    const result = assessGoldGrams([
      tx({ type: 'BUY', quantity: 10.5, price: 700, amount: 7350 }),
      tx({ type: 'SELL', quantity: 0.5, price: 710, amount: 355, occurredAt: new Date('2026-11-02T10:00:00+08:00') }),
      tx({ type: 'VALUATION', amount: 99999 }),
    ], 'gold')
    expect(result.reliable).toBe(true)
    expect(result.ledgerGrams).toBeCloseTo(10)
    expect(result.suggestion).toBeNull()
  })

  it('只有总市值时不反推克数；金额和单价齐全的买入只作为待确认建议', () => {
    const lump = assessGoldGrams([tx({ type: 'VALUATION', amount: 50000 })], 'gold')
    expect(lump.reliable).toBe(false)
    expect(lump.ledgerGrams).toBe(0)
    expect(lump.suggestion).toBeNull()

    const implied = assessGoldGrams([
      tx({ type: 'BUY', quantity: null, price: 700, amount: 3500 }),
    ], 'gold')
    expect(implied.reliable).toBe(false)
    expect(implied.suggestion).toEqual({ grams: 5, costAmount: 3500 })
  })

  it('手动估值不改变黄金的可投资范围', () => {
    expect(isInvestableAsset({ cls: 'GOLD', manual: true })).toBe(true)
    expect(isInvestableAsset({ cls: 'GOLD', manual: false })).toBe(true)
    expect(isInvestableAsset({ cls: 'STOCK', manual: true })).toBe(false)
  })
})