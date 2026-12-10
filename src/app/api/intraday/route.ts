import { type NextRequest } from 'next/server'
import { intradaySeriesBatch, type IntradaySeries } from '@/lib/market/intraday'
import { yahooIndexIntraday } from '@/lib/market/yahoo'
import { fundEstimateMinuteSeries } from '@/lib/market/fund-engine'
import { shouldUseOfficialNav } from '@/lib/market/eastmoney-fund'
import { latestNav } from '@/lib/market/fund-holdings'
import { getSession } from '@/lib/session'
import { prisma } from '@/lib/db'
import { scopedDb } from '@/lib/scoped'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const responseCache = new Map<string, { at: number; payload: { asOf: string; series: Record<string, IntradaySeries> } }>()
const RESPONSE_CACHE_TTL = 20_000

export async function GET(req: NextRequest) {
  let symbols = (req.nextUrl.searchParams.get('symbols') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 30)

  const ctx = await getSession()

  // symbols=all → 当前家庭全部非现金/房产资产的 symbol（移动端「看盘 · 全持仓」分时）
  if (symbols.includes('all') && ctx) {
    const db = scopedDb(prisma, ctx)
    const rows = await db.asset.findMany({
      where: { familyId: ctx.familyId, cls: { notIn: ['CASH', 'REAL_ESTATE'] } },
      select: { symbol: true },
    })
    symbols = [...new Set(rows.map((r) => r.symbol))].slice(0, 30)
  }

  // cls === 'FUND' 的资产走内部估值分钟序列，其余走行情分钟线
  const fundSymbols: string[] = []
  if (ctx) {
    const db = scopedDb(prisma, ctx)
    const rows = await db.asset.findMany({ where: { symbol: { in: symbols }, cls: 'FUND' } })
    fundSymbols.push(...rows.map((r) => r.symbol))
  }
  const fundSet = new Set(fundSymbols)
  const yahooIndexSymbols = symbols.filter((s) => s.startsWith('^'))
  const yahooIndexSet = new Set(yahooIndexSymbols)
  const marketSymbols = symbols.filter((s) => !fundSet.has(s) && !yahooIndexSet.has(s))
  const cacheKey = `${[...symbols].sort().join(',')}|fund:${[...fundSymbols].sort().join(',')}`
  const cached = responseCache.get(cacheKey)
  if (cached && Date.now() - cached.at < RESPONSE_CACHE_TTL) return Response.json(cached.payload)

  // 今日正式净值公布前可以返回当日分时，收盘后继续使用最后一个已知点。
  const now = new Date()
  const estimableFunds: string[] = []
  await Promise.all(
    fundSymbols.map(async (s) => {
      try {
        const nav = await latestNav(s)
        if (!shouldUseOfficialNav(nav.date, now)) estimableFunds.push(s)
      } catch {
        /* 净值取不到时保守估值 */
        estimableFunds.push(s)
      }
    }),
  )

  const map = await intradaySeriesBatch(marketSymbols, 'EXCHANGE')
  await Promise.all(
    yahooIndexSymbols.map(async (symbol) => {
      try {
        const series = await yahooIndexIntraday(symbol)
        map.set(symbol, series)
      } catch {
        // 指数分时拉取失败不影响主组合分时
      }
    }),
  )
  await Promise.all(
    estimableFunds.map(async (symbol) => {
      const { points, prevClose, baseNavDate, confidencePct } = await fundEstimateMinuteSeries(symbol, now)
      const lastPoint = points.at(-1)
      if (!lastPoint) return
      map.set(symbol, { symbol, currency: 'CNY', points, prevClose, source: 'FUND-ENGINE' })
      if (!prevClose || !baseNavDate || confidencePct == null || !Number.isFinite(lastPoint.price) || lastPoint.price <= 0) return
      const marketAsOf = new Date(Math.floor(lastPoint.t / 60_000) * 60_000)
      const point = {
        estimateReturn: lastPoint.price / prevClose - 1,
        estimatedNav: lastPoint.price,
        confidence: confidencePct / 100,
        baseNavDate,
      }
      await prisma.fundEstimate.upsert({
        where: { symbol_marketAsOf_closeSample: { symbol, marketAsOf, closeSample: false } },
        create: { symbol, marketAsOf, ...point },
        update: point,
      })
    }),
  )

  const payload = {
    asOf: new Date().toISOString(),
    series: Object.fromEntries(map),
  }
  responseCache.set(cacheKey, { at: Date.now(), payload })
  return Response.json(payload)
}
