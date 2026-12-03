import { prisma } from '@/lib/db'
import { sgeSessionDate } from '@/lib/engine/sge-session'
import { dateKeyAt } from '@/lib/engine/watch-market'
import { isSgeGoldSymbol } from '@/lib/market/gold'
import { recentExchangeMinutes, type IntradayPoint } from '@/lib/market/intraday'

type AssetRequest = { id: string; symbol: string; fund: boolean; us: boolean; days: Set<string> }
const MINUTE = 60_000

export async function loadReportSnapshotMinutes(
  requests: AssetRequest[],
  window: { from: Date; to: Date },
  now: Date,
) {
  const fundSymbols = [...new Set(requests.filter((asset) => asset.fund).map((asset) => asset.symbol))]
  const [funds, exchange] = await Promise.all([
    fundSymbols.length ? prisma.fundEstimate.findMany({
      where: {
        symbol: { in: fundSymbols },
        closeSample: false,
        createdAt: { lte: now },
        OR: [
          { marketAsOf: { gte: window.from, lt: window.to } },
          { marketAsOf: null, createdAt: { gte: window.from, lt: window.to } },
        ],
      },
      select: { symbol: true, createdAt: true, marketAsOf: true, estimatedNav: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }) : [],
    Promise.all(requests.filter((asset) => !asset.fund).map(async (asset) =>
      [asset.id, await recentExchangeMinutes(asset.symbol, asset.days)] as const)),
  ])

  const fundPoints = new Map<string, IntradayPoint[]>()
  for (const row of funds) {
    const t = Math.floor((row.marketAsOf ?? row.createdAt).getTime() / MINUTE) * MINUTE
    const localMinute = (t / MINUTE + 8 * 60) % (24 * 60)
    if (!(localMinute >= 570 && localMinute <= 690 || localMinute >= 780 && localMinute <= 900)) continue
    const points = fundPoints.get(row.symbol) ?? []
    points.push({ t, price: Number(row.estimatedNav) })
    fundPoints.set(row.symbol, points)
  }

  const exchangePoints = new Map(exchange)
  const result = new Map<string, Map<string, IntradayPoint[]>>()
  for (const asset of requests) {
    const series = (asset.fund ? fundPoints.get(asset.symbol) : exchangePoints.get(asset.id)) ?? []
    const byDay = new Map<string, Map<number, IntradayPoint>>()
    for (const point of series) {
      if (!Number.isFinite(point.t) || point.t > now.getTime() || !(point.price > 0) || !Number.isFinite(point.price)) continue
      // Au99.99 night trading opens the next session, including Monday after a Friday night.
      const day = isSgeGoldSymbol(asset.symbol)
        ? sgeSessionDate(new Date(point.t))
        : dateKeyAt(point.t, asset.us ? 'America/New_York' : 'Asia/Shanghai')
      if (!day || !asset.days.has(day)) continue
      const points = byDay.get(day) ?? new Map<number, IntradayPoint>()
      points.set(point.t, point)
      byDay.set(day, points)
    }
    result.set(asset.id, new Map([...byDay].map(([day, points]) =>
      [day, [...points.values()].sort((a, b) => a.t - b.t)])))
  }
  return result
}
