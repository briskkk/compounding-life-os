// GET /api/thermometer/qdii — 读取或刷新海外宽基 QDII ETF 实时溢价快照（含美股期货）
import { type NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getSession } from '@/lib/session'
import { parsePreferences } from '@/lib/preferences'
import { normalizeQdiiConfig, type QdiiCustomWatchItem } from '@/lib/engine/qdii-premium'
import { loadQdiiPremiumSnapshot } from '@/lib/market/qdii-premium-data'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }

export async function GET(req: NextRequest) {
  const ctx = await getSession()
  if (!ctx) return NextResponse.json({ ok: false, error: '请先登录' }, { status: 401, headers })

  const force = req.nextUrl.searchParams.get('refresh') === '1'
  const extraCodesParam = req.nextUrl.searchParams.get('codes')

  let customWatchlist: QdiiCustomWatchItem[] = []
  if (ctx.userId) {
    const userRow = await prisma.user.findUnique({ where: { id: ctx.userId }, select: { preferences: true } })
    customWatchlist = normalizeQdiiConfig(parsePreferences(userRow?.preferences ?? null).qdiiPremium).customWatchlist
  }

  if (extraCodesParam) {
    const existing = new Set(customWatchlist.map((c) => c.symbol))
    for (const rawCode of extraCodesParam.split(',').slice(0, 20)) {
      const code = rawCode.trim()
      if (/^\d{6}$/.test(code) && !existing.has(code)) {
        existing.add(code)
        customWatchlist.push({ symbol: code, group: 'CUSTOM' })
      }
    }
  }

  const data = await loadQdiiPremiumSnapshot({ customWatchlist, force })
  return NextResponse.json({ ok: true, data }, { headers })
}
