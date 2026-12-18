// GET /api/search-index — 全局命令面板（⌘K）按需拉取的资产与账户轻量索引
// 避免 RootLayout 在每次页面导航时重复查询资产与账户表
import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { scopedDb } from '@/lib/scoped'
import { getSession } from '@/lib/session'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET() {
  const ctx = await getSession()
  if (!ctx) {
    return NextResponse.json({ ok: false, error: '请先登录' }, { status: 401, headers: { 'Cache-Control': 'private, no-store' } })
  }
  const db = scopedDb(prisma, ctx)
  const [assets, accounts] = await Promise.all([
    db.asset.findMany({
      where: { cls: { not: 'CASH' } },
      select: { id: true, symbol: true, name: true },
      orderBy: { name: 'asc' },
      take: 200,
    }),
    db.account.findMany({
      select: { id: true, name: true, currency: true },
      orderBy: { createdAt: 'asc' },
      take: 80,
    }),
  ])
  return NextResponse.json(
    { ok: true, assets, accounts },
    { headers: { 'Cache-Control': 'private, max-age=30' } },
  )
}
