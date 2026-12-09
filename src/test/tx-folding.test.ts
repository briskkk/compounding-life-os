import { describe, expect, it } from 'vitest'
import { foldSettlementLegs } from '@/lib/engine/tx-folding'

describe('交易流水结算腿折叠', () => {
  const sample = [
    { id: 'buy-1', settleOfId: null, label: '买入基金' },
    { id: 'settle-1', settleOfId: 'buy-1', label: '银行取出结算' },
    { id: 'div-1', settleOfId: null, label: '现金分红' },
    { id: 'orphan-settle', settleOfId: 'missing-parent', label: '跨页或单账户筛选下的结算腿' },
  ]

  it('开启复合视图时将同页配对结算腿折叠到主流水，并保留孤立结算腿', () => {
    const res = foldSettlementLegs(sample, true)
    expect(res.foldedCount).toBe(1)
    expect(res.visibleRows.map((r) => r.id)).toEqual(['buy-1', 'div-1', 'orphan-settle'])
    expect(res.foldedByParent.get('buy-1')?.map((r) => r.id)).toEqual(['settle-1'])
  })

  it('关闭复合视图时原样返回全部双腿流水', () => {
    const res = foldSettlementLegs(sample, false)
    expect(res.foldedCount).toBe(0)
    expect(res.visibleRows).toHaveLength(4)
    expect(res.foldedByParent.size).toBe(0)
  })
})
