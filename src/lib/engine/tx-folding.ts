/**
 * 交易流水复合视图折叠（纯函数）：
 * 将带有 `settleOfId` 且主流水在当前页可见的关联现金结算腿折叠到主流水名下，
 * 不修改底层账本事实；若按银行账户或类型筛选导致主流水不在当前页，则保留原结算腿可见。
 */
export interface FoldableTx {
  id: string
  settleOfId: string | null
}

export interface FoldedTxResult<T extends FoldableTx> {
  visibleRows: T[]
  foldedByParent: Map<string, T[]>
  foldedCount: number
}

export function foldSettlementLegs<T extends FoldableTx>(rows: T[], enabled: boolean): FoldedTxResult<T> {
  const foldedByParent = new Map<string, T[]>()
  if (!enabled || rows.length === 0) {
    return { visibleRows: rows, foldedByParent, foldedCount: 0 }
  }

  const parentIds = new Set(rows.map((row) => row.id))
  const visibleRows: T[] = []
  let foldedCount = 0

  for (const row of rows) {
    if (row.settleOfId && row.settleOfId !== row.id && parentIds.has(row.settleOfId)) {
      const bucket = foldedByParent.get(row.settleOfId) ?? []
      bucket.push(row)
      foldedByParent.set(row.settleOfId, bucket)
      foldedCount += 1
      continue
    }
    visibleRows.push(row)
  }

  return { visibleRows, foldedByParent, foldedCount }
}
