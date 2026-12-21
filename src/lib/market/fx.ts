// 外汇折算：US/HK 标的报价 × 汇率 → 人民币口径
// 实时源：新浪 fx_susdcny / fx_shkdcny（1 小时缓存）；失败回落数据库最后一笔真实汇率并明确标记陈旧
// 历史源：RateBar 表按 (pair, date) 落库每日汇率，快照重建按当日汇率折算（缺失回落最近可用）
import type { PrismaClient } from '@prisma/client'
import { parseSymbol } from './symbols'
import { dateKeyAt } from '../engine/watch-market'
import { providerChain } from './index'

const TTL = 3600_000
const STALE_RETRY_TTL = 60_000
const SIMULATED_FX = { USDCNY: 7.1, HKDCNY: 0.91 }

interface FxRuntimeState {
  cached: (FxRates & { cachedAt: number }) | null
  pending: Promise<FxRates> | null
  lastError: string | null
  lastErrorAt: number | null
}

const globalForFx = globalThis as unknown as { __portfolioFxRuntime?: FxRuntimeState }
const fxRuntime = globalForFx.__portfolioFxRuntime ?? {
  cached: null,
  pending: null,
  lastError: null,
  lastErrorAt: null,
}
fxRuntime.pending ??= null
globalForFx.__portfolioFxRuntime = fxRuntime

export interface FxRates {
  USDCNY: number
  HKDCNY: number
  source: 'SINA' | 'RATE_BAR' | 'SIMULATED'
  /** 汇率对应的数据时点；RATE_BAR 为两组汇率中较旧的日期。 */
  asOf: string
  /** 实时源报文自带的牌价日期（YYYY-MM-DD，按币种对）；缺失时回落 asOf。 */
  quoteDates?: Partial<Record<FxPair, string>>
  /** true 表示实时源不可用，当前使用最后一笔真实历史汇率。 */
  stale: boolean
}

export interface FxConversionRates {
  USDCNY: number
  HKDCNY: number
}

const CNY_ONLY_RATES: FxConversionRates = { USDCNY: 1, HKDCNY: 1 }

function requiresForeignExchange(currencies: Iterable<string>): boolean {
  for (const currency of currencies) {
    if (currency === 'USD' || currency === 'HKD') return true
  }
  return false
}

/** 纯人民币组合直接使用单位汇率，不访问外部汇率源。 */
export async function fxRatesForCurrencies(
  db: PrismaClient,
  currencies: Iterable<string>,
): Promise<FxConversionRates> {
  if (!requiresForeignExchange(currencies)) return CNY_ONLY_RATES
  return fxRates(db)
}

/** SSR 首屏优先使用已落库的真实汇率，同时后台刷新实时汇率。 */
export async function fxRatesForCurrenciesSWR(
  db: PrismaClient,
  currencies: Iterable<string>,
): Promise<FxConversionRates> {
  if (!requiresForeignExchange(currencies)) return CNY_ONLY_RATES
  if (providerChain().every((provider) => provider.label === 'SIMULATED')) return fxRates(db)

  const cached = fxRuntime.cached
  const cacheTtl = cached?.stale ? STALE_RETRY_TTL : TTL
  if (cached && Date.now() - cached.cachedAt < cacheTtl) {
    return { USDCNY: cached.USDCNY, HKDCNY: cached.HKDCNY }
  }
  if (cached) {
    void refreshFxRates(db).catch(() => undefined)
    return { USDCNY: cached.USDCNY, HKDCNY: cached.HKDCNY }
  }

  const historical = await lastRealRates(db)
  if (!historical) return fxRates(db)
  fxRuntime.cached = { ...historical, cachedAt: Date.now() }
  void refreshFxRates(db).catch(() => undefined)
  return { USDCNY: historical.USDCNY, HKDCNY: historical.HKDCNY }
}

function parseSinaPair(
  text: string,
  key: 'fx_susdcny' | 'fx_shkdcny',
): { rate: number; quoteDate?: string } | null {
  const fields = text.match(new RegExp(`${key}="([^"]*)"`))?.[1].split(',')
  const rate = Number(fields?.[1])
  if (!Number.isFinite(rate) || rate <= 0) return null
  const tail = fields?.at(-1)?.trim()
  const quoteDate = tail && /^\d{4}-\d{2}-\d{2}$/.test(tail) ? tail : undefined
  return { rate, quoteDate }
}

export function parseSinaFx(text: string): {
  USDCNY: number
  HKDCNY: number
  quoteDates?: Partial<Record<FxPair, string>>
} | null {
  const usd = parseSinaPair(text, 'fx_susdcny')
  const hkd = parseSinaPair(text, 'fx_shkdcny')
  if (!usd || !hkd) return null
  const quoteDates: Partial<Record<FxPair, string>> = {}
  if (usd.quoteDate) quoteDates.USDCNY = usd.quoteDate
  if (hkd.quoteDate) quoteDates.HKDCNY = hkd.quoteDate
  return {
    USDCNY: usd.rate,
    HKDCNY: hkd.rate,
    ...(Object.keys(quoteDates).length > 0 ? { quoteDates } : {}),
  }
}

async function lastRealRates(db: PrismaClient): Promise<FxRates | null> {
  const [usd, hkd] = await Promise.all(
    FX_PAIRS.map((pair) => db.rateBar.findFirst({
      where: { pair, source: { notIn: ['FALLBACK', 'SIMULATED'] } },
      orderBy: { date: 'desc' },
    })),
  )
  if (!usd || !hkd) return null
  const usdRate = Number(usd.rate)
  const hkdRate = Number(hkd.rate)
  if (!Number.isFinite(usdRate) || usdRate <= 0 || !Number.isFinite(hkdRate) || hkdRate <= 0) return null
  return {
    USDCNY: usdRate,
    HKDCNY: hkdRate,
    source: 'RATE_BAR',
    asOf: new Date(Math.min(usd.date.getTime(), hkd.date.getTime())).toISOString(),
    stale: true,
  }
}

async function fetchFxRates(db: PrismaClient): Promise<FxRates> {
  try {
    const res = await fetch('https://hq.sinajs.cn/list=fx_susdcny,fx_shkdcny', {
      headers: { Referer: 'https://finance.sina.com.cn' },
      signal: AbortSignal.timeout(6000),
      cache: 'no-store',
    })
    if (!res.ok) throw new Error(`新浪汇率源响应异常 ${res.status}`)
    const text = await res.text()
    const parsed = parseSinaFx(text)
    if (!parsed) throw new Error('新浪汇率源报文解析失败')
    const live: FxRates = {
      ...parsed,
      source: 'SINA',
      asOf: new Date().toISOString(),
      stale: false,
    }
    fxRuntime.cached = { ...live, cachedAt: Date.now() }
    fxRuntime.lastError = null
    fxRuntime.lastErrorAt = null
    return live
  } catch (error) {
    fxRuntime.lastError = error instanceof Error ? error.message : String(error)
    fxRuntime.lastErrorAt = Date.now()
  }
  const historical = await lastRealRates(db)
  if (!historical) {
    throw new Error(`实时汇率不可用，且没有可回落的历史真实汇率：${fxRuntime.lastError ?? '未知错误'}`)
  }
  fxRuntime.cached = { ...historical, cachedAt: Date.now() }
  return historical
}

function refreshFxRates(db: PrismaClient): Promise<FxRates> {
  if (fxRuntime.pending) return fxRuntime.pending
  const request = fetchFxRates(db).finally(() => {
    fxRuntime.pending = null
  })
  fxRuntime.pending = request
  return request
}

export async function fxRates(db: PrismaClient): Promise<FxRates> {
  const simulatedOnly = providerChain().every((provider) => provider.label === 'SIMULATED')
  if (simulatedOnly) {
    const simulated: FxRates = {
      ...SIMULATED_FX,
      source: 'SIMULATED',
      asOf: new Date().toISOString(),
      stale: false,
    }
    fxRuntime.cached = { ...simulated, cachedAt: Date.now() }
    return simulated
  }
  const cached = fxRuntime.cached
  const cacheTtl = cached?.stale ? STALE_RETRY_TTL : TTL
  if (cached && Date.now() - cached.cachedAt < cacheTtl) {
    const { cachedAt: _cachedAt, ...rates } = cached
    return rates
  }
  return refreshFxRates(db)
}

export function fxHealth(): {
  source: FxRates['source'] | null
  asOf: string | null
  stale: boolean | null
  lastError: string | null
  lastErrorAt: number | null
} {
  return {
    source: fxRuntime.cached?.source ?? null,
    asOf: fxRuntime.cached?.asOf ?? null,
    stale: fxRuntime.cached?.stale ?? null,
    lastError: fxRuntime.lastError,
    lastErrorAt: fxRuntime.lastErrorAt,
  }
}

/** 测试用：清空汇率缓存和诊断状态。 */
export function resetFxCache(): void {
  fxRuntime.cached = null
  fxRuntime.pending = null
  fxRuntime.lastError = null
  fxRuntime.lastErrorAt = null
}

/** 该标的 1 单位外币 = 多少人民币（CN_A/FUND/OTHER = 1） */
export function cnyRateFor(symbol: string, rates: { USDCNY: number; HKDCNY: number }): number {
  const market = parseSymbol(symbol).market
  if (market === 'US') return rates.USDCNY
  if (market === 'HK') return rates.HKDCNY
  return 1
}

export const FX_PAIRS = ['USDCNY', 'HKDCNY'] as const
export type FxPair = (typeof FX_PAIRS)[number]

const ECB_SERIES = ['USD', 'CNY', 'HKD'] as const

function parseCsvLine(line: string): string[] {
  const values: string[] = []
  let value = ''
  let quoted = false
  for (let index = 0; index < line.length; index++) {
    const char = line[index]
    if (char === '"') {
      if (quoted && line[index + 1] === '"') {
        value += '"'
        index += 1
      } else quoted = !quoted
    } else if (char === ',' && !quoted) {
      values.push(value)
      value = ''
    } else value += char
  }
  values.push(value)
  return values
}

/** 解析 ECB Data API csvdata；返回「1 EUR = ? 单位目标币种」的日度序列。 */
export function parseEcbFxCsv(csv: string): Map<string, number> {
  const lines = csv.replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean)
  if (lines.length < 2) return new Map()
  const headers = parseCsvLine(lines[0])
  const dateIndex = headers.indexOf('TIME_PERIOD')
  const valueIndex = headers.indexOf('OBS_VALUE')
  if (dateIndex < 0 || valueIndex < 0) throw new Error('ECB 汇率报文缺少 TIME_PERIOD/OBS_VALUE')
  const result = new Map<string, number>()
  for (const line of lines.slice(1)) {
    const values = parseCsvLine(line)
    const date = values[dateIndex]
    const rate = Number(values[valueIndex])
    if (/^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(rate) && rate > 0) result.set(date, rate)
  }
  return result
}

async function fetchEcbSeries(currency: (typeof ECB_SERIES)[number], from: string, to: string): Promise<Map<string, number>> {
  const url = `https://data-api.ecb.europa.eu/service/data/EXR/D.${currency}.EUR.SP00.A?startPeriod=${from}&endPeriod=${to}&format=csvdata`
  const response = await fetch(url, {
    headers: { Accept: 'text/csv' },
    signal: AbortSignal.timeout(15_000),
    cache: 'no-store',
  })
  if (!response.ok) throw new Error(`ECB 汇率源响应异常 ${response.status}`)
  const series = parseEcbFxCsv(await response.text())
  if (series.size === 0) throw new Error(`ECB 汇率源无 ${currency} 历史数据`)
  return series
}

/**
 * 以 ECB 欧元基准日度参考汇率回填 USDCNY / HKDCNY。
 * ECB 同日公布「1 EUR = x 币种」，交叉相除得到人民币口径；已有 SINA 等真实记录不覆盖。
 */
export async function backfillHistoricalFx(db: PrismaClient, from: Date, to = new Date()): Promise<number> {
  const startKey = dateKeyAt(from)
  const end = new Date(Math.min(to.getTime(), Date.now() - 86400000))
  const endKey = dateKeyAt(end)
  if (startKey > endKey) return 0

  const bounds = await Promise.all(FX_PAIRS.map(async (pair) => ({
    pair,
    first: await db.rateBar.findFirst({ where: { pair }, orderBy: { date: 'asc' } }),
    last: await db.rateBar.findFirst({ where: { pair }, orderBy: { date: 'desc' } }),
  })))
  const startMs = new Date(`${startKey}T00:00:00Z`).getTime()
  const endMs = new Date(`${endKey}T00:00:00Z`).getTime()
  const alreadyCovered = bounds.every(({ first, last }) => (
    first != null
    && last != null
    && first.date.getTime() <= startMs + 7 * 86400000
    && last.date.getTime() >= endMs - 7 * 86400000
  ))
  if (alreadyCovered) return 0

  const [usd, cny, hkd] = await Promise.all(ECB_SERIES.map((currency) => fetchEcbSeries(currency, startKey, endKey)))
  const existing = await db.rateBar.findMany({
    where: { pair: { in: [...FX_PAIRS] }, date: { gte: new Date(startMs), lte: new Date(endMs) } },
    select: { pair: true, date: true },
  })
  const existingKeys = new Set(existing.map((row) => `${row.pair}|${dateKeyAt(row.date)}`))
  const rows: { pair: FxPair; date: Date; rate: number; source: string }[] = []
  for (const [date, cnyPerEur] of cny) {
    const usdPerEur = usd.get(date)
    const hkdPerEur = hkd.get(date)
    if (!usdPerEur || !hkdPerEur) continue
    const day = new Date(`${date}T00:00:00Z`)
    const values: [FxPair, number][] = [
      ['USDCNY', cnyPerEur / usdPerEur],
      ['HKDCNY', cnyPerEur / hkdPerEur],
    ]
    for (const [pair, rate] of values) {
      if (existingKeys.has(`${pair}|${date}`) || !Number.isFinite(rate) || rate <= 0) continue
      rows.push({ pair, date: day, rate, source: 'ECB' })
    }
  }
  for (let index = 0; index < rows.length; index += 500) {
    await db.rateBar.createMany({ data: rows.slice(index, index + 500) })
  }
  return rows.length
}

/** 内存中的历史汇率表：pair → 升序日期 → 汇率 */
export interface FxSeries {
  times: number[]
  rates: number[]
}

export type FxSeriesMap = Map<string, FxSeries>

const DAY_MS = 86_400_000

/** 判断 YYYY-MM-DD 是否为周六或周日。 */
export function isWeekendDayKey(dayKey: string): boolean {
  const stamp = Date.parse(`${dayKey}T00:00:00Z`)
  if (!Number.isFinite(stamp)) return false
  const weekday = new Date(stamp).getUTCDay()
  return weekday === 0 || weekday === 6
}

/**
 * 将汇率日期归属到外汇交易日（周一至周五）：
 * 纽约周五尾盘对应北京时间周六凌晨，周六/周日的实时牌价或刷新记录统一归并到周五，
 * 避免在休市周末产生单独的 RateBar 和伪交易日汇兑收益。
 */
export function fxTradingDateKey(dayKey: string): string {
  const stamp = Date.parse(`${dayKey}T00:00:00Z`)
  if (!Number.isFinite(stamp)) return dayKey
  const weekday = new Date(stamp).getUTCDay()
  if (weekday === 6) return new Date(stamp - DAY_MS).toISOString().slice(0, 10)
  if (weekday === 0) return new Date(stamp - 2 * DAY_MS).toISOString().slice(0, 10)
  return dayKey
}

/** 从 RateBar 读出全部历史汇率（升序）；若库内残留旧版周末记录，读取时先归并到对应周五。 */
export async function loadFxSeries(db: PrismaClient): Promise<FxSeriesMap> {
  const rows = await db.rateBar.findMany({ orderBy: { date: 'asc' } })
  const map: FxSeriesMap = new Map()
  for (const r of rows) {
    const dayKey = fxTradingDateKey(dateKeyAt(r.date))
    const time = Date.parse(`${dayKey}T00:00:00Z`)
    const rate = Number(r.rate)
    let s = map.get(r.pair)
    if (!s) {
      s = { times: [], rates: [] }
      map.set(r.pair, s)
    }
    const lastIndex = s.times.length - 1
    if (lastIndex >= 0 && s.times[lastIndex] === time) {
      s.rates[lastIndex] = rate
    } else {
      s.times.push(time)
      s.rates.push(rate)
    }
  }
  return map
}

/** 清理旧版按北京自然日落库的周末 RateBar：将周末有效汇率归并到对应周五，并删除周六/周日记录。 */
export async function purgeWeekendRateBars(
  db: PrismaClient,
): Promise<{ purged: number; earliestChanged: Date | null }> {
  const rows = await db.rateBar.findMany({ orderBy: { date: 'asc' } })
  const weekendRows = rows.filter((row) => isWeekendDayKey(dateKeyAt(row.date)))
  if (weekendRows.length === 0) return { purged: 0, earliestChanged: null }

  const existingByKey = new Map(rows.map((row) => [`${row.pair}|${dateKeyAt(row.date)}`, row]))
  const fridayUpdates = new Map<string, { pair: string; date: Date; rate: number; source: string }>()
  let earliestChanged: Date | null = null

  for (const row of weekendRows) {
    const fridayKey = fxTradingDateKey(dateKeyAt(row.date))
    const fridayDate = new Date(`${fridayKey}T00:00:00Z`)
    if (!earliestChanged || fridayDate < earliestChanged) earliestChanged = fridayDate
    const key = `${row.pair}|${fridayKey}`
    const existingFriday = existingByKey.get(key)
    const rate = Number(row.rate)
    if (Number.isFinite(rate) && rate > 0 && (
      !existingFriday
      || (row.source === 'SINA' && existingFriday.source === 'SINA')
      || existingFriday.source === 'FALLBACK'
      || existingFriday.source === 'SIMULATED'
    )) {
      fridayUpdates.set(key, { pair: row.pair, date: fridayDate, rate, source: row.source })
    }
  }

  await db.$transaction([
    ...[...fridayUpdates.values()].map((item) => db.rateBar.upsert({
      where: { pair_date: { pair: item.pair, date: item.date } },
      create: item,
      update: { rate: item.rate, source: item.source },
    })),
    db.rateBar.deleteMany({
      where: { id: { in: weekendRows.map((row) => row.id) } },
    }),
  ])

  return { purged: weekendRows.length, earliestChanged }
}

/** 把实时汇率按外汇交易日幂等写入 RateBar；周末归并到周五，历史回落值不复制。 */
export async function persistDailyFx(db: PrismaClient, rates: FxRates): Promise<number> {
  if (rates.source !== 'SINA' || rates.stale) return 0
  const fallbackDay = Number.isFinite(Date.parse(rates.asOf))
    ? dateKeyAt(new Date(rates.asOf))
    : dateKeyAt(new Date())
  let written = 0
  for (const pair of FX_PAIRS) {
    const rate = pair === 'USDCNY' ? rates.USDCNY : rates.HKDCNY
    if (!Number.isFinite(rate) || rate <= 0) continue
    const rawDay = rates.quoteDates?.[pair] ?? fallbackDay
    const tradingDay = fxTradingDateKey(rawDay)
    const date = new Date(`${tradingDay}T00:00:00Z`)
    await db.rateBar.upsert({
      where: { pair_date: { pair, date } },
      create: { pair, date, rate, source: rates.source },
      update: { rate, source: rates.source },
    })
    written += 1
  }
  return written
}

/** 纯函数：某日某币种的折算汇率。RateBar 当日优先，缺失回落最近可用；再无回落实时/最后真实汇率。 */
export function fxRateAt(
  series: FxSeriesMap,
  live: { USDCNY: number; HKDCNY: number },
  currency: string,
  date?: Date,
): number {
  const pair = currency === 'USD' ? 'USDCNY' : currency === 'HKD' ? 'HKDCNY' : null
  if (!pair) return 1
  const s = series.get(pair)
  if (s && s.times.length > 0) {
    const target = date ? Date.parse(`${dateKeyAt(date)}T00:00:00Z`) : Number.POSITIVE_INFINITY
    let lo = 0
    let hi = s.times.length - 1
    let ans = -1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (s.times[mid] <= target) {
        ans = mid
        lo = mid + 1
      } else hi = mid - 1
    }
    if (ans >= 0) return s.rates[ans]
  }
  return pair === 'USDCNY' ? live.USDCNY : live.HKDCNY
}

/** 折算可回落；汇兑收益观察要求当日和此前都有存档汇率。 */
export function fxValuation(series: FxSeriesMap, live: { USDCNY: number; HKDCNY: number }) {
  const rateAt = (currency: string, date?: Date) => fxRateAt(series, live, currency, date)
  const dates = new Map([...series].map(([pair, item]) => [pair, new Set(item.times.slice(1))]))
  function fxChangedAt(currency: string, date: Date) {
    const pair = currency === 'USD' ? 'USDCNY' : currency === 'HKD' ? 'HKDCNY' : null
    const day = Date.parse(`${dateKeyAt(date)}T00:00:00Z`)
    return pair != null && dates.get(pair)?.has(day) === true
      && Math.abs(rateAt(currency, date) - rateAt(currency, new Date(day - 86400000))) >= 1e-12
  }
  return { rateAt, fxChangedAt }
}

/** 生成快照重建用的按日汇率函数：RateBar 当日优先，缺失回落最近可用，再无回落实时/最后真实汇率。 */
export async function fxRateAtFactory(
  db: PrismaClient,
  currencies: Iterable<string>,
): Promise<(currency: string, date?: Date) => number> {
  return (await loadFxValuation(db, currencies)).rateAt
}

export async function loadFxValuation(db: PrismaClient, currencies: Iterable<string>): Promise<ReturnType<typeof fxValuation>> {
  if (!requiresForeignExchange(currencies)) return { rateAt: () => 1, fxChangedAt: () => false }
  const [series, live] = await Promise.all([loadFxSeries(db), fxRates(db)])
  return fxValuation(series, live)
}
