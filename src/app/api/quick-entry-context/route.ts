import type { NextRequest } from 'next/server'
import { prisma } from '@/lib/db'
import { scopedDb } from '@/lib/scoped'
import { getSession } from '@/lib/session'
import { foldTransactions, holdingsIndex } from '@/lib/engine/ledger'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }

export async function GET(_req: NextRequest) {
  const ctx = await getSession()
  if (!ctx) return Response.json({ error: '请先登录' }, { status: 401, headers })
  const db = scopedDb(prisma, ctx)

  const [accounts, assets, allTxs] = await Promise.all([
    db.account.findMany({ include: { settlementAccount: true }, orderBy: { createdAt: 'asc' } }),
    db.asset.findMany({ where: { cls: { not: 'HUAWEI_STOCK' } }, include: { fundTradePolicy: true }, orderBy: { name: 'asc' } }),
    db.transaction.findMany({ orderBy: [{ occurredAt: 'asc' }, { createdAt: 'asc' }] }),
  ])

  const assetClsById = new Map(assets.map((a) => [a.id, a.cls]))
  const assetCcyById = new Map(assets.map((a) => [a.id, a.currency]))
  const holdings = holdingsIndex(foldTransactions(
    allTxs
      .filter((t) => assetClsById.has(t.assetId))
      .map((t) => ({
        accountId: t.accountId,
        assetId: t.assetId,
        type: t.type,
        quantity: t.quantity == null ? null : Number(t.quantity),
        price: t.price == null ? null : Number(t.price),
        amount: Number(t.amount),
        fee: Number(t.fee),
        occurredAt: t.occurredAt,
        navDate: t.navDate,
        assetClass: assetClsById.get(t.assetId)!,
        internal: t.internal,
        voidedAt: t.voidedAt,
        currency: assetCcyById.get(t.assetId),
      })),
  ))

  return Response.json({
    accounts: accounts.map((a) => ({
      id: a.id,
      name: a.name,
      currency: a.currency,
      settlementAccountId: a.settlementAccountId,
      settlementAccountName: a.settlementAccount?.name ?? null,
    })),
    assets: assets.map((a) => ({
      id: a.id,
      symbol: a.symbol,
      name: a.name,
      cls: a.cls,
      currency: a.currency,
      fundPolicy: a.fundTradePolicy
        ? {
            purchaseFeeRate: a.fundTradePolicy.purchaseFeeRate,
            redemptionFeeRules: a.fundTradePolicy.redemptionFeeRules,
            purchaseSuspendedFrom: a.fundTradePolicy.purchaseSuspendedFrom?.toISOString() ?? null,
            purchaseSuspendedUntil: a.fundTradePolicy.purchaseSuspendedUntil?.toISOString() ?? null,
            sourceName: a.fundTradePolicy.sourceName,
          }
        : null,
    })),
    holdings,
  }, { headers })
}
