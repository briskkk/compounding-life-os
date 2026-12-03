// 盘中分时路由：A 股/ETF 走腾讯分钟线；US/HK 走 Yahoo 分钟线；上金所 Au99.99 近期场次走东财分时；其余无分时数据
import type { Bar, MarketDataProvider, QuoteData } from './provider'
import { secidFor } from './eastmoney-kline'
import { parseSymbol, toTencentKlineCode, type MarketRoute } from './symbols'
import { sgeSessionDate } from '@/lib/engine/sge-session'
import { yahooIntraday, type IntradaySeries, type IntradayPoint } from './yahoo'
import { tencentProvider } from './tencent'
import { quoteSmart } from './index'
import { dateKeyAt } from '@/lib/engine/watch-market'
import { exchangeTimeToIso } from './quote-time'
import { fundEstimateMinuteSeries } from './fund-engine'

export type { IntradaySeries, IntradayPoint }

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(8000), cache: 'no-store' })
  if (!res.ok) throw new Error(`分钟线响应异常 ${res.status}`)
  return res.json()
}

/** 解析腾讯分钟线 "HHMM price volume amount" 字符串数组（纯函数，可测试） */
export function parseTencentMinutes(rows: string[], ymd: string): IntradayPoint[] {
  const out: IntradayPoint[] = []
  for (const row of rows) {
    const [hhmm, price] = row.split(' ')
    const p = Number(price)
    if (!hhmm || !Number.isFinite(p)) continue
    const hh = hhmm.slice(0, 2)
    const mm = hhmm.slice(2, 4)
    out.push({ t: new Date(`${ymd}T${hh}:${mm}:00+08:00`).getTime(), price: p })
  }
  return out
}

type TencentMinuteDay = { date: string; data: string[] }

async function tencentMinuteDays(code: string) {
  const json = (await fetchJson(`https://web.ifzq.gtimg.cn/appstock/app/day/query?code=${code}`)) as {
    data?: Record<string, { data?: TencentMinuteDay[]; qt?: Record<string, string[]> }>
  }
  return json.data?.[code]
}

function tencentDayKey(raw: string) {
  return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`
}

/** 腾讯原始代码分钟线（指数等不走标的代码规范的代码直取，如 sh000300） */
export async function tencentMinuteSeries(code: string): Promise<IntradaySeries | null> {
  try {
    const node = await tencentMinuteDays(code)
    const dayBlock = node?.data?.[0]
    if (!dayBlock || !dayBlock.date || !Array.isArray(dayBlock.data)) return null
    const points = parseTencentMinutes(dayBlock.data, tencentDayKey(dayBlock.date))
    if (points.length === 0) return null
    // qt 段第 4 字段为昨收
    const qtFields = Object.values(node?.qt ?? {})[0]
    const prevClose = qtFields ? Number(qtFields[4]) : null
    return { symbol: code, currency: 'CNY', points, prevClose: Number.isFinite(prevClose) ? prevClose : null, source: 'TENCENT' }
  } catch {
    return null
  }
}

/** 获取单标的当日分时序列；无分时数据的标的返回 null */
export async function intradaySeries(symbol: string, route: MarketRoute = 'AUTO'): Promise<IntradaySeries | null> {
  const parsed = parseSymbol(symbol, route)
  try {
    if (parsed.market === 'CN_A') {
      const code = toTencentKlineCode(parsed)
      if (!code) return null
      const series = await tencentMinuteSeries(code)
      return series ? { ...series, symbol } : null
    }
    if (parsed.market === 'US' || parsed.market === 'HK') {
      return await yahooIntraday(symbol)
    }
    if (parsed.market === 'FUND') {
      // 场外基金：内部估值引擎合成分钟序列（重仓股 + 沪深300 分钟线）
      const { points, prevClose } = await fundEstimateMinuteSeries(symbol)
      if (points.length === 0) return null
      return { symbol, currency: 'CNY', points, prevClose, source: 'FUND-ENGINE' }
    }
    return null // OTHER 无盘中分时
  } catch {
    return null
  }
}

/** Tencent US/HK endpoints supply the latest session. Only use an exact date match. */
async function latestTencentForeignMinutes(symbol: string, market: 'US' | 'HK', days: ReadonlySet<string>) {
  const code = toTencentKlineCode(parseSymbol(symbol, 'EXCHANGE'))
  if (!code || !days.size) return []
  const endpoint = market === 'US' ? 'usMinute' : 'hkMinute'
  const json = (await fetchJson(`https://web.ifzq.gtimg.cn/appstock/app/${endpoint}/query?code=${code}`)) as {
    data?: Record<string, { data?: TencentMinuteDay }>
  }
  const block = json.data?.[code]?.data
  if (!block?.date || !Array.isArray(block.data)) return []
  const day = tencentDayKey(block.date)
  if (!days.has(day)) return []
  const open = exchangeTimeToIso(`${day}T09:30:00`, market)
  if (!open) return []

  const rows = block.data.flatMap((row) => {
    if (typeof row !== 'string') return []
    const [clock, rawPrice, volume] = row.trim().split(/\s+/)
    if (!/^\d{4}$/.test(clock)) return []
    const hour = Number(clock.slice(0, 2))
    const minute = Number(clock.slice(2))
    const price = Number(rawPrice)
    const fromOpen = hour * 60 + minute - 570
    if (hour > 23 || minute > 59 || fromOpen < 0 || !(price > 0) || !Number.isFinite(price)) return []
    return [{ t: Date.parse(open) + fromOpen * 60_000, price, volume }]
  })
  // Some half-day sessions are padded with repeats through the normal close.
  let end = rows.length
  while (end > 1 && rows[end - 1].price === rows[end - 2].price
      && rows[end - 1].volume === rows[end - 2].volume) end--
  return rows.slice(0, end).map(({ t, price }) => ({ t, price }))
}

/** 东财 Au99.99 分时行："YYYY-MM-DD HH:MM,price"。无效价格不生成点。 */
function parseSgeMinuteTrend(row: string): IntradayPoint | null {
  const comma = row.indexOf(',')
  if (comma < 0) return null
  const match = /^(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2})$/.exec(row.slice(0, comma))
  const price = Number(row.slice(comma + 1).split(',')[0])
  if (!match || !(price > 0) || !Number.isFinite(price)) return null
  const t = Date.parse(`${match[1]}T${match[2]}:${match[3]}:00+08:00`)
  return Number.isFinite(t) ? { t, price } : null
}

/** 东财分时接口目前只返回大约五个最近场次。更早的请求日没分钟证据。 */
async function recentSgeMinutes(symbol: string, days: ReadonlySet<string>): Promise<IntradayPoint[]> {
  const secid = secidFor(symbol, 'EXCHANGE')
  if (!secid || days.size === 0) return []
  const url = `https://push2his.eastmoney.com/api/qt/stock/trends2/get?secid=${secid}`
    + '&fields1=f1&fields2=f51,f53&ndays=5&iscr=0'
  const res = await fetch(url, {
    signal: AbortSignal.timeout(8000),
    cache: 'no-store',
    headers: { Referer: 'https://quote.eastmoney.com/' },
  })
  if (!res.ok) return []
  const json = await res.json() as { data?: { trends?: unknown } | null }
  const trends = json.data?.trends
  if (!Array.isArray(trends)) return []
  return trends.flatMap((row) => {
    if (typeof row !== 'string') return []
    const point = parseSgeMinuteTrend(row)
    if (!point) return []
    const session = sgeSessionDate(new Date(point.t))
    return session && days.has(session) ? [point] : []
  })
}

/** Only return exchange minutes that belong to the explicitly requested sessions. */
export async function recentExchangeMinutes(symbol: string, days: ReadonlySet<string>): Promise<IntradayPoint[]> {
  const parsed = parseSymbol(symbol, 'EXCHANGE')
  try {
    if (parsed.market === 'SGE') return await recentSgeMinutes(symbol, days)
    if (parsed.market === 'CN_A') {
      const code = toTencentKlineCode(parsed)
      if (!code) return []
      const node = await tencentMinuteDays(code)
      return (node?.data ?? []).flatMap((day) => {
        if (!day.date || !Array.isArray(day.data)) return []
        const key = tencentDayKey(day.date)
        return days.has(key) ? parseTencentMinutes(day.data, key) : []
      })
    }
    if (parsed.market === 'US' || parsed.market === 'HK') {
      const series = await yahooIntraday(symbol, '5d').catch(() => null)
      const zone = parsed.market === 'US' ? 'America/New_York' : 'Asia/Shanghai'
      const found = new Set<string>()
      const points = (series?.points ?? []).filter((point) => {
        const day = dateKeyAt(point.t, zone)
        if (!days.has(day)) return false
        found.add(day)
        return true
      })
      const missing = new Set([...days].filter((day) => !found.has(day)))
      const fallback = await latestTencentForeignMinutes(symbol, parsed.market, missing).catch(() => [])
      return [...points, ...fallback]
    }
  } catch {
    // Missing provider history does not prevent the daily return report.
  }
  return []
}

/** 批量获取（并发，逐个容错） */
export async function intradaySeriesBatch(symbols: string[], route: MarketRoute = 'AUTO'): Promise<Map<string, IntradaySeries>> {
  const map = new Map<string, IntradaySeries>()
  await Promise.all(
    symbols.map(async (s) => {
      const series = await intradaySeries(s, route)
      if (series) map.set(s, series)
    }),
  )
  return map
}

/** 无分时标的的兜底：用当前报价构造单点序列（前端恒平线展示） */
export async function staticSeries(symbol: string): Promise<IntradaySeries | null> {
  try {
    const q: QuoteData = await quoteSmart(symbol)
    return { symbol, currency: 'CNY', points: [{ t: Date.now(), price: q.price }], prevClose: q.prevClose, source: q.source }
  } catch {
    return null
  }
}

export type { Bar, MarketDataProvider }
