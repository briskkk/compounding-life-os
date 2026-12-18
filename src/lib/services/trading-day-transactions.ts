import { prisma } from '@/lib/db'
import { REPORT_DAY_MS, tradingDayOf, tradingDayTransactionIsVisible } from '@/lib/engine/trading-day'
import { fundNavDayRange } from '@/lib/market/fund-nav'
import { scopedDb, type FamilyCtx } from '@/lib/scoped'

interface TradingDayTransaction {
  id: string
  assetId: string
  assetClass: string
  type: string
  assetName: string
  amount: number
  currency: string
  internal: boolean
}

export async function loadTradingDayTransactions(
  ctx: FamilyCtx, first: string, last: string, now: Date, assetIds?: string[],
) {
  const start = fundNavDayRange(first)
  const end = fundNavDayRange(last)
  const byDay = new Map<string, TradingDayTransaction[]>()
  if (!start || !end || first > last || assetIds?.length === 0) return byDay
  const db = scopedDb(prisma, ctx)
  const assetSelection = { name: true, currency: true, cls: true, symbol: true, manual: true } as const
  const rows = await db.transaction.findMany({
    where: {
      voidedAt: null,
      OR: [
        // A Friday-night SGE trade belongs to Monday; a US trade can cross into Beijing's next morning.
        { occurredAt: { gte: new Date(start.from.getTime() - 3 * REPORT_DAY_MS), lt: new Date(end.to.getTime() + REPORT_DAY_MS) } },
        { navDate: { gte: start.from, lt: end.to } },
      ],
    },
    include: { asset: { select: assetSelection } },
    orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
  })
  if (rows.length === 0) return byDay
  const byId = new Map(rows.map((row) => [row.id, row]))
  const parentIds = new Set(rows.flatMap((row) => row.settleOfId && !byId.has(row.settleOfId) ? [row.settleOfId] : []))
  const linkedIds = rows.filter((row) => row.asset.cls === 'FUND' && !row.settleOfId
    && (row.occurredAt < start.from || row.occurredAt >= end.to)).map((row) => row.id)
  if (parentIds.size || linkedIds.length) {
    const related = await db.transaction.findMany({
      where: { voidedAt: null, OR: [{ id: { in: [...parentIds] } }, { settleOfId: { in: linkedIds } }] },
      include: { asset: { select: assetSelection } },
    })
    for (const row of related) byId.set(row.id, row)
  }

  const selected = assetIds && new Set(assetIds)
  for (const row of [...byId.values()].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || a.id.localeCompare(b.id))) {
    if (row.type === 'REVERSAL' || (selected && !selected.has(row.assetId))) continue
    const parent = row.settleOfId ? byId.get(row.settleOfId) : undefined
    if (!tradingDayTransactionIsVisible(row, row.asset, now) && !(parent
      && parent.occurredAt.getTime() === row.occurredAt.getTime()
      && tradingDayTransactionIsVisible(parent, parent.asset, now))) continue
    const day = tradingDayOf(row, row.asset, parent ? { tx: parent, asset: parent.asset } : undefined)
    if (day < first || day > last) continue
    const dayRows = byDay.get(day) ?? []
    dayRows.push({
      id: row.id, assetId: row.assetId, assetClass: row.asset.cls, type: row.type, assetName: row.asset.name,
      amount: Number(row.amount), currency: row.asset.currency, internal: row.internal,
    })
    byDay.set(day, dayRows)
  }
  return byDay
}
