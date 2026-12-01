// 行情历史落库：PriceBar 按 (symbol, date) 去重，重建快照时优先读库
import type { PrismaClient } from '@prisma/client'
import type { Bar, QuoteData } from './provider'
import { historySmart } from './index'
import { eastmoneyFundProvider } from './eastmoney-fund'
import { closeAt } from './simulated'
import { simulatedAllowed } from './index'
import { parseSymbol } from './symbols'
import { SGE_BENCHMARK_SYMBOL, aliasGoldPrices, isSgeGoldSymbol, priceLookupSymbols } from './gold'
import { dateKeyAt } from '../engine/watch-market'
import { attributionDateKey, portfolioDayOffset } from '../engine/portfolio-day'
import type { MarketRoute } from './index'
import { exchangeBarAfterClose } from './quote-time'

const DAY = 86400000
const REFRESH_OVERLAP_DAYS = 7

export interface PersistHistoryResult {
  symbol: string
  count: number
  source: string
  status: 'FETCHED' | 'CACHED' | 'FAILED'
  changedFrom?: string
  error?: string
}

/** 清理旧路由把场内标的误写为基金净值的派生行情，随后由交易所源重新回填。 */
export async function purgeMisroutedFundBars(db: PrismaClient, marketSymbols: string[]): Promise<number> {
  const symbols = [...new Set(marketSymbols)]
  if (symbols.length === 0) return 0
  const result = await db.priceBar.deleteMany({
    where: {
      symbol: { in: symbols },
      source: 'EASTMONEY-FUND',
    },
  })
  return result.count
}

async function historyWindows(
  db: PrismaClient,
  symbol: string,
  from: Date,
  to: Date,
): Promise<{ from: Date; to: Date }[]> {
  const existing = await db.priceBar.aggregate({
    where: { symbol, source: { not: 'SIMULATED' } },
    _min: { date: true },
    _max: { date: true },
  })
  const earliest = existing._min.date
  const latest = existing._max.date
  if (!earliest || !latest) return [{ from, to }]

  const windows: { from: Date; to: Date }[] = []
  if (earliest.getTime() - from.getTime() > DAY) {
    windows.push({ from, to: new Date(earliest.getTime() - DAY) })
  }
  const tailFrom = new Date(Math.max(from.getTime(), latest.getTime() - REFRESH_OVERLAP_DAYS * DAY))
  if (tailFrom <= to) windows.push({ from: tailFrom, to })
  return windows
}

/** 将已经取得的行情直接落库，避免页面为持久化重复请求同一段历史。 */
export async function persistBars(
  db: PrismaClient,
  symbol: string,
  bars: Bar[],
  source: string,
): Promise<number> {
  if (bars.length === 0) return 0
  const now = new Date()
  const latestPossible = dateKeyAt(now)
  const recent = dateKeyAt(now.getTime() - DAY)
  const market = parseSymbol(symbol, 'EXCHANGE').market
  // 同一 (symbol, date) 去重（保留最后一条），防止 createMany 内部自撞唯一约束
  const byDay = new Map<number, Bar>()
  for (const bar of bars) {
    const day = dateKeyAt(bar.date)
    if (source !== 'SIMULATED' && (day > latestPossible
      || (source !== 'EASTMONEY-FUND' && day >= recent && !exchangeBarAfterClose(market, day, now)))) continue
    byDay.set(bar.date.getTime(), bar)
  }
  const sorted = [...byDay.values()].sort((a, b) => a.date.getTime() - b.date.getTime())
  if (sorted.length === 0) return 0
  // 删除 + 写入包在同一事务：并发自愈落库时两批操作不会交错，避免唯一约束竞争
  await db.$transaction([
    db.priceBar.deleteMany({
      where: {
        symbol,
        date: { gte: sorted[0].date, lte: sorted.at(-1)!.date },
      },
    }),
    db.priceBar.createMany({
      data: sorted.map((bar) => ({ symbol, date: bar.date, close: bar.close, source })),
    }),
  ])
  return sorted.length
}

/** 拉取并落库指定标的的历史日线（先清区间再批量写入，幂等） */
export async function persistHistory(
  db: PrismaClient,
  symbols: string[],
  from: Date,
  to: Date,
  options?: { route?: MarketRoute },
): Promise<PersistHistoryResult[]> {
  const results: PersistHistoryResult[] = []
  const canonicalSymbols = [...new Set(symbols.map((symbol) => isSgeGoldSymbol(symbol) ? SGE_BENCHMARK_SYMBOL : symbol))]
  for (const symbol of canonicalSymbols) {
    let count = 0
    let changedFrom: Date | undefined
    let attempted = false
    let fetched = false
    const sources = new Set<string>()
    const errors: string[] = []
    for (const window of await historyWindows(db, symbol, from, to)) {
      attempted = true
      const result = await historySmart(symbol, window.from, window.to, { route: options?.route })
      if (result.status === 'FAILED') {
        errors.push(...result.errors.map((item) => `${item.provider}: ${item.message}`))
        continue
      }
      const { bars, source } = result
      if (bars.length === 0) continue
      const written = await persistBars(db, symbol, bars, source)
      if (written === 0) continue
      fetched = true
      const firstBar = bars.reduce((earliest, bar) => bar.date < earliest ? bar.date : earliest, bars[0].date)
      if (!changedFrom || firstBar < changedFrom) changedFrom = firstBar
      count += written
      sources.add(source)
    }
    results.push({
      symbol,
      count,
      source: [...sources].join('+') || (attempted ? 'NONE' : 'CACHED'),
      status: fetched ? 'FETCHED' : attempted ? 'FAILED' : 'CACHED',
      ...(changedFrom ? { changedFrom: changedFrom.toISOString() } : {}),
      ...(errors.length > 0 ? { error: [...new Set(errors)].join('；') } : {}),
    })
  }
  return results
}

/** 基金资产：官方净值历史落库（T-1 单位净值序列） */
export async function persistFundHistory(
  db: PrismaClient,
  symbols: string[],
  from: Date,
  to: Date,
): Promise<PersistHistoryResult[]> {
  const results: PersistHistoryResult[] = []
  for (const symbol of symbols) {
    try {
      let count = 0
      let changedFrom: Date | undefined
      let attempted = false
      for (const window of await historyWindows(db, symbol, from, to)) {
        attempted = true
        const bars = await eastmoneyFundProvider.history(symbol, window.from, window.to)
        if (bars.length > 0) {
          const firstBar = bars.reduce((earliest, bar) => bar.date < earliest ? bar.date : earliest, bars[0].date)
          if (!changedFrom || firstBar < changedFrom) changedFrom = firstBar
        }
        count += await persistBars(db, symbol, bars, 'EASTMONEY-FUND')
      }
      results.push({
        symbol,
        count,
        source: count > 0 ? 'EASTMONEY-FUND' : 'CACHED',
        status: count > 0 ? 'FETCHED' : attempted ? 'FAILED' : 'CACHED',
        ...(changedFrom ? { changedFrom: changedFrom.toISOString() } : {}),
        ...(attempted && count === 0 ? { error: '东财基金源未返回历史净值' } : {}),
      })
    } catch (error) {
      results.push({
        symbol,
        count: 0,
        source: 'NONE',
        status: 'FAILED',
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return results
}

export interface PriceSeries {
  times: number[] // 升序时间戳
  closes: number[]
  valuationDates: string[]
  sources: string[]
}

export interface PriceObservation {
  close: number
  valuationDate: string
  source: string
  nextValuationDate?: string | null
  live?: boolean
}

/**
 * 读取每个标的最近两个真实日线观测，供 SSR 非阻塞估值。
 * `tradingDate` 是**交易所交易日**（不做北京归属偏移，由 engine/portfolio-day 判定）。
 * 模拟数据不可作为真实账本的行情回落。
 */
export async function loadLatestPersistedQuotes(
  db: PrismaClient,
  symbols: string[],
  options?: { before: Date; requirePrevious: true },
): Promise<Map<string, QuoteData>> {
  const uniqueSymbols = [...new Set(symbols)]
  if (uniqueSymbols.length === 0) return new Map()
  const rowsBySymbol = await Promise.all(uniqueSymbols.map(async (symbol) => ({
    symbol,
    rows: await db.priceBar.findMany({
      where: { symbol, source: { not: 'SIMULATED' }, ...(options && { date: { lt: options.before } }) },
      orderBy: { date: 'desc' },
      take: 2,
      select: { date: true, close: true, source: true },
    }),
  })))
  const receivedAt = new Date().toISOString()
  const result = new Map<string, QuoteData>()
  for (const { symbol, rows } of rowsBySymbol) {
    const latest = rows[0]
    if (!latest || (options?.requirePrevious && rows.length < 2)) continue
    const price = Number(latest.close)
    const prevClose = Number(rows[1]?.close ?? latest.close)
    if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(prevClose) || prevClose <= 0) continue
    result.set(symbol, {
      symbol,
      price,
      prevClose,
      changePct: price / prevClose - 1,
      asOf: latest.date.toISOString(),
      receivedAt,
      tradingDate: dateKeyAt(latest.date),
      source: `PERSISTED:${latest.source}`,
      freshness: 'STALE',
    })
  }
  return result
}

/**
 * 从 PriceBar 读出内存价格表。
 * 日期键按**北京归属日**平移（ADR-027）：美股一场落在北京次日，因此美股日线
 * 以 `交易所交易日 + 1 天` 进入组合估值、收益日历和资产收益序列；
 * A 股 / 港股 / 基金净值不变。PriceBar 本身仍保存真实交易所交易日，
 * 数据健康与跨源核验不经过本函数。
 */
export async function loadPriceSeries(db: PrismaClient, symbols: string[], basis: 'beijing' | 'market' = 'beijing'): Promise<Map<string, PriceSeries>> {
  if (symbols.length === 0) return new Map()
  const rows = await db.priceBar.findMany({
    where: { symbol: { in: symbols }, ...(basis === 'market' && !simulatedAllowed() && { source: { not: 'SIMULATED' } }) },
    orderBy: { date: 'asc' },
    select: { symbol: true, date: true, close: true, source: true },
  })
  const map = new Map<string, PriceSeries>()
  const offsetBySymbol = new Map<string, 0 | 1>()
  const now = new Date()
  const latestPossible = dateKeyAt(now)
  const recent = dateKeyAt(now.getTime() - DAY)
  for (const r of rows) {
    const exchangeDateKey = dateKeyAt(r.date)
    if (basis === 'market' && r.source !== 'SIMULATED' && (exchangeDateKey > latestPossible
      || (r.source !== 'EASTMONEY-FUND' && exchangeDateKey >= recent
        && !exchangeBarAfterClose(parseSymbol(r.symbol, 'EXCHANGE').market, exchangeDateKey, now)))) continue
    let s = map.get(r.symbol)
    if (!s) {
      s = { times: [], closes: [], valuationDates: [], sources: [] }
      map.set(r.symbol, s)
    }
    if (basis === 'beijing' && !offsetBySymbol.has(r.symbol)) offsetBySymbol.set(r.symbol, portfolioDayOffset({ symbol: r.symbol }))
    const offset = offsetBySymbol.get(r.symbol) ?? 0
    s.times.push(basis === 'market' ? Date.parse(`${exchangeDateKey}T00:00:00Z`) : r.date.getTime() + offset * DAY)
    s.closes.push(Number(r.close))
    s.valuationDates.push(offset === 0 ? exchangeDateKey : attributionDateKey({ symbol: r.symbol }, exchangeDateKey)!)
    s.sources.push(r.source)
  }
  const benchmark = map.get(SGE_BENCHMARK_SYMBOL)
  if (benchmark) {
    for (const symbol of symbols) {
      if (isSgeGoldSymbol(symbol) && !map.has(symbol)) map.set(symbol, benchmark)
    }
  }
  return map
}

export async function loadAssetPriceSeries(
  db: PrismaClient,
  assets: { cls: string; symbol: string; manual: boolean }[],
  basis: 'beijing' | 'market' = 'beijing',
): Promise<Map<string, PriceSeries>> {
  const map = await loadPriceSeries(db, priceLookupSymbols(assets), basis)
  return aliasGoldPrices(map, assets)
}

function lastIndexAtOrBefore(s: PriceSeries, ms: number): number {
  let lo = 0
  let hi = s.times.length - 1
  let ans = -1
  const target = Math.floor(ms / DAY) * DAY
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (s.times[mid] <= target) {
      ans = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  return ans
}

/** 返回估值价格及其所属市场/基金估值日期，供快照判断是否沿用旧价格。 */
export function priceObservationAtFn(map: Map<string, PriceSeries>): (symbol: string, date: Date) => PriceObservation | undefined {
  return (symbol, date) => {
    const s = map.get(symbol) ?? (isSgeGoldSymbol(symbol) ? map.get(SGE_BENCHMARK_SYMBOL) : undefined)
    if (!s) return undefined
    const index = lastIndexAtOrBefore(s, date.getTime())
    if (index < 0) return undefined
    return {
      close: s.closes[index],
      valuationDate: s.valuationDates[index],
      source: s.sources[index],
      nextValuationDate: s.valuationDates[index + 1] ?? null,
    }
  }
}

/** 生成价格函数：库中历史优先；非标资产的模拟价格仅在显式模拟模式下允许回落。 */
export function priceAtFn(map: Map<string, PriceSeries>): (symbol: string, date: Date) => number | undefined {
  const observationAt = priceObservationAtFn(map)
  return (symbol, date) => {
    const observation = observationAt(symbol, date)
    if (observation) return observation.close
    return parseSymbol(symbol).market === 'OTHER' && simulatedAllowed() ? closeAt(symbol, date) : undefined
  }
}
