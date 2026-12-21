// GET /api/thermometer/qdii/history?symbol=513100 — 拉取单只 QDII ETF 近 1 年历史溢价率曲线与个人买卖打点
import { type NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { scopedDb } from '@/lib/scoped'
import { getSession } from '@/lib/session'
import { DEFAULT_QDII_ETFS, type QdiiTradeMarker } from '@/lib/engine/qdii-premium'
import { loadQdiiHistoricalPremium } from '@/lib/market/qdii-premium-data'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }

export async function GET(req: NextRequest) {
  const ctx = await getSession()
  if (!ctx) return NextResponse.json({ ok: false, error: '请先登录' }, { status: 401, headers })

  const symbol = (req.nextUrl.searchParams.get('symbol') ?? '').trim()
  if (!/^\d{6}$/.test(symbol)) {
    return NextResponse.json({ ok: false, error: '请提供 6 位 ETF 代码' }, { status: 400, headers })
  }

  const currentParam = req.nextUrl.searchParams.get('current')
  const parsedCurrent = currentParam != null && currentParam !== '' ? Number(currentParam) : null
  const currentPremiumRate = parsedCurrent != null && Number.isFinite(parsedCurrent) ? parsedCurrent : null
  const tzParam = req.nextUrl.searchParams.get('tz')
  const isDefaultUs = DEFAULT_QDII_ETFS.some((e) => e.symbol === symbol)
  const isUsCrossTimezone = tzParam === 'same' ? false : tzParam === 'us' ? true : isDefaultUs
  const force = req.nextUrl.searchParams.get('refresh') === '1'

  const db = scopedDb(prisma, ctx)
  const oneYearAgo = new Date(Date.now() - 400 * 86_400_000)
  const asset = await db.asset.findFirst({
    where: { symbol },
    select: { id: true },
  })
  const trades: QdiiTradeMarker[] = asset
    ? (
        await db.transaction.findMany({
          where: {
            assetId: asset.id,
            voidedAt: null,
            internal: false,
            type: { in: ['BUY', 'SELL'] },
            occurredAt: { gte: oneYearAgo },
          },
          select: { occurredAt: true, type: true, amount: true },
          orderBy: { occurredAt: 'asc' },
        })
      ).map((tx) => ({
        date: tx.occurredAt.toISOString().slice(0, 10),
        type: tx.type as 'BUY' | 'SELL',
        amountCny: Number(tx.amount),
      }))
    : []

  try {
    const data = await loadQdiiHistoricalPremium(symbol, {
      isUsCrossTimezone,
      currentPremiumRate,
      trades,
      force,
    })
    return NextResponse.json({ ok: true, data }, { headers })
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : '历史溢价数据暂不可用' },
      { status: 502, headers },
    )
  }
}
