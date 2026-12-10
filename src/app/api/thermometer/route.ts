// GET /api/thermometer — 读取或强制刷新全球市场情绪、波动率与宽基估值原始快照
import { type NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/session'
import { loadGlobalMarketThermometer } from '@/lib/market/thermometer-data'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }

export async function GET(req: NextRequest) {
  const ctx = await getSession()
  if (!ctx) return NextResponse.json({ ok: false, error: '请先登录' }, { status: 401, headers })

  const force = req.nextUrl.searchParams.get('refresh') === '1'
  const raw = await loadGlobalMarketThermometer({ force })
  return NextResponse.json({ ok: true, data: raw }, { headers })
}
