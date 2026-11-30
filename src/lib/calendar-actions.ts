'use server'

// 收益日历读操作：当日流水（VIEWER 可读，RLS 作用域与页面一致）
import { prisma } from './db'
import { scopedDb } from './scoped'
import { getSession } from './session'
import { tradingDayOf } from './engine/trading-day'
import { fundNavDayRange } from './market/fund-nav'

export interface CalendarDayTransaction {
  id: string
  type: string
  assetName: string
  amount: number
  currency: string
  internal: boolean
}

export type CalendarDayTransactionsResult =
  | { ok: true; txs: CalendarDayTransaction[] }
  | { ok: false; error: string }

/** 收益日历与回放共用交易日归属，真实成交时刻用于排序。 */
export async function getCalendarDayTransactions(dateKey: string, assetIds?: string[]): Promise<CalendarDayTransactionsResult> {
  const window = fundNavDayRange(dateKey)
  if (!window) return { ok: false, error: '日期格式不正确' }
  const ctx = await getSession()
  if (!ctx) return { ok: false, error: '尚未初始化家庭空间' }
  if (assetIds !== undefined && (!Array.isArray(assetIds) || assetIds.some((id) => typeof id !== 'string')))
    return { ok: false, error: '资产筛选不正确' }
  const db = scopedDb(prisma, ctx)
  const assetSelection = { name: true, currency: true, cls: true, symbol: true, manual: true } as const
  const rows = await db.transaction.findMany({
    where: {
      voidedAt: null,
      OR: [
        { occurredAt: { gte: window.from, lt: new Date(window.to.getTime() + 86_400_000) } },
        { navDate: { gte: window.from, lt: window.to } },
      ],
    },
    include: { asset: { select: assetSelection } },
    orderBy: { occurredAt: 'asc' },
  })
  const related = rows.length > 0 ? await db.transaction.findMany({
    where: {
      voidedAt: null,
      OR: [
        { id: { in: rows.flatMap((row) => row.settleOfId ? [row.settleOfId] : []) } },
        { settleOfId: { in: rows.filter((row) => !row.settleOfId).map((row) => row.id) } },
      ],
    },
    include: { asset: { select: assetSelection } },
  }) : []
  const byId = new Map([...rows, ...related].map((row) => [row.id, row]))
  const selected = assetIds && new Set(assetIds)
  const now = new Date()
  const matches = [...byId.values()].filter((row) => {
    if (row.type === 'REVERSAL' || (selected && !selected.has(row.assetId))) return false
    const parent = row.settleOfId ? byId.get(row.settleOfId) : undefined
    return (row.occurredAt <= now || (parent && parent.occurredAt <= now && row.occurredAt.getTime() === parent.occurredAt.getTime()))
      && tradingDayOf(row, row.asset, parent ? { tx: parent, asset: parent.asset } : undefined) === dateKey
  }).sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || a.id.localeCompare(b.id))
  return {
    ok: true,
    txs: matches.map((row) => ({
      id: row.id,
      type: row.type,
      assetName: row.asset.name,
      amount: Number(row.amount),
      currency: row.asset.currency,
      internal: row.internal,
    })),
  }
}
