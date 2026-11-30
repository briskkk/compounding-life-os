import type { NextRequest } from 'next/server'
import { dateKeyAt } from '@/lib/engine/watch-market'
import { fundNavDayRange } from '@/lib/market/fund-nav'
import { apiWriteAuthCtx } from '@/lib/services/api-auth'
import { desktopJson, desktopScope } from '@/lib/services/desktop-api'
import { loadDesktopReportSnapshot } from '@/lib/services/report-snapshot'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  try {
    const auth = await apiWriteAuthCtx(req)
    if (!auth.ctx?.userId) return desktopJson({ ok: false, error: 'User session required' }, 401)
    const today = dateKeyAt(new Date())
    const date = req.nextUrl.searchParams.get('date') ?? today
    if (!fundNavDayRange(date) || date > today) return desktopJson({ ok: false, error: '请选择有效的当前或历史日期' }, 400)
    const [scope, snapshot] = await Promise.all([desktopScope(auth.ctx), loadDesktopReportSnapshot(auth.ctx, date)])
    return desktopJson({ ok: true, scope, snapshot })
  } catch {
    return desktopJson({ ok: false, error: '投资日报快照读取失败' }, 500)
  }
}
