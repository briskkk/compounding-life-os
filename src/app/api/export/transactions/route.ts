import type { NextRequest } from 'next/server'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/db'
import { scopedDb } from '@/lib/scoped'
import { toCsv, txToCsvRecord, TX_CSV_HEADERS } from '@/lib/export'
import { apiReadAuthCtx } from '@/lib/services/api-auth'
import type { TxType } from '@/lib/engine/types'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export async function GET(req: NextRequest) {
  // 共享认证：用户会话优先，回落全局 PORTFOLIO_API_KEY；失败保持导出页「未初始化」语义
  const auth = await apiReadAuthCtx(req)
  if (!auth.ctx) return new Response('未初始化', { status: 400 })
  const ctx = auth.ctx
  const db = scopedDb(prisma, ctx)
  const sp = req.nextUrl.searchParams
  const account = sp.get('account') || ''
  const type = sp.get('type') || ''
  const q = (sp.get('q') || '').trim()
  const batch = sp.get('batch') || ''
  const date = sp.get('date') || ''
  const from = sp.get('from') || ''
  const to = sp.get('to') || ''

  const occurredAtFilter: Prisma.DateTimeFilter | undefined = date && DATE_RE.test(date)
    ? { gte: new Date(`${date}T00:00:00`), lte: new Date(`${date}T23:59:59.999`) }
    : (from && DATE_RE.test(from)) || (to && DATE_RE.test(to))
      ? {
          ...(from && DATE_RE.test(from) ? { gte: new Date(`${from}T00:00:00`) } : {}),
          ...(to && DATE_RE.test(to) ? { lte: new Date(`${to}T23:59:59.999`) } : {}),
        }
      : undefined

  const where: Prisma.TransactionWhereInput = {
    voidedAt: null,
    internal: false,
    type: type ? (type as TxType) : { not: 'REVERSAL' },
    asset: { cls: { not: 'HUAWEI_STOCK' } },
    ...(account ? { accountId: account } : {}),
    ...(batch ? { importBatchId: batch } : {}),
    ...(occurredAtFilter ? { occurredAt: occurredAtFilter } : {}),
    ...(q
      ? {
          OR: [
            { asset: { name: { contains: q } } },
            { asset: { symbol: { contains: q } } },
            { note: { contains: q } },
          ],
        }
      : {}),
  }

  const txs = await db.transaction.findMany({
    where,
    include: { account: true, asset: true },
    orderBy: { occurredAt: 'asc' },
  })
  const records = txs.map((t) =>
    txToCsvRecord({
      occurredAt: t.occurredAt,
      accountName: t.account.name,
      symbol: t.asset.symbol,
      cls: t.asset.cls,
      type: t.type,
      quantity: t.quantity == null ? null : Number(t.quantity),
      price: t.price == null ? null : Number(t.price),
      amount: Number(t.amount),
      fee: Number(t.fee),
      note: t.note,
    }),
  )
  const csv = toCsv(records, TX_CSV_HEADERS)
  return new Response(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="family-wealth-transactions.csv"`,
    },
  })
}
