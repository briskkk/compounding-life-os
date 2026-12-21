// 海外宽基 QDII ETF 实时溢价率 & 1 年历史溢价率数据采集层
// 1. 腾讯批量报价（qt.gtimg.cn）：单次请求拿到现价、IOPV、交易所溢价率、成交额、规模、最新官方净值与停牌状态。
// 2. 新浪美股期指与现货（hq.sinajs.cn）：hf_NQ / hf_ES 盘中涨跌 + gb_ndx / gb_inx 现货收盘日防重复叠加。
// 3. 1 年历史溢价（按需拉取 + 6h 缓存）：东财不复权日 K（fqt=0）+ 东财官方净值（pingzhongdata），严格 T-1 对齐。
// 4. 任意外部源失败均独立降级，绝不伪造生产行情；MARKET_PROVIDER=simulated 时返回确定性模拟数据。

import { recordRequest } from './cache'
import { secidFor } from './eastmoney-kline'
import { cnDayKey, fetchNavSeries } from './fund-holdings'
import { providerChain, simulatedProvider } from './index'
import { parseSinaUsSessionTime } from './sina'
import { exchangePrefix } from './symbols'
import { parseTencentDate } from './tencent'
import {
  DEFAULT_QDII_ETFS,
  DEFAULT_QDII_SYMBOL_SET,
  computeHistoricalPremiumSeries,
  inferQdiiGroupFromName,
  type HistoricalNavPoint,
  type HistoricalPriceBar,
  type QdiiCustomWatchItem,
  type QdiiEtfQuoteRaw,
  type QdiiHistoricalPremiumResult,
  type QdiiIndexGroup,
  type QdiiPremiumRawSnapshot,
  type QdiiTradeMarker,
  type UsFuturesQuote,
} from '@/lib/engine/qdii-premium'

const SINA_HEADERS = { Referer: 'https://finance.sina.com.cn' }

// ── 进程级分层缓存（兼容 next dev 热更） ──────────────────────────────────────

interface CacheSlot<T> {
  at: number
  value: T
}

interface QdiiCacheState {
  snapshots?: Partial<Record<string, CacheSlot<QdiiPremiumRawSnapshot>>>
  history?: Partial<Record<string, CacheSlot<{ bars: HistoricalPriceBar[]; navs: HistoricalNavPoint[] }>>>
  pending?: Partial<Record<string, Promise<QdiiPremiumRawSnapshot>>>
}

const globalForQdii = globalThis as unknown as { __portfolioQdiiCache?: QdiiCacheState }
const cacheState: QdiiCacheState = globalForQdii.__portfolioQdiiCache ?? {}
globalForQdii.__portfolioQdiiCache = cacheState

const INTRADAY_TTL_MS = 45 * 1000 // A 股盘中 45 秒
const OFF_HOURS_TTL_MS = 10 * 60 * 1000 // 盘后/休市 10 分钟
const HISTORY_TTL_MS = 6 * 60 * 60 * 1000 // 历史日线与净值 6 小时

function isCnMarketHours(now = new Date()): boolean {
  const cn = new Date(now.getTime() + 8 * 3600_000)
  const dow = cn.getUTCDay()
  if (dow === 0 || dow === 6) return false
  const mins = cn.getUTCHours() * 60 + cn.getUTCMinutes()
  return mins >= 9 * 60 + 15 && mins <= 15 * 60 + 5
}

function decodeGbk(buf: ArrayBuffer): string {
  try {
    return new TextDecoder('gbk').decode(buf)
  } catch {
    return new TextDecoder('utf-8').decode(buf)
  }
}

function toFinitePositive(raw: string | undefined): number | null {
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? n : null
}

function toFiniteNumber(raw: string | undefined): number | null {
  if (raw == null || raw.trim() === '') return null
  const n = Number(raw)
  return Number.isFinite(n) ? n : null
}

// ── 1. 腾讯 ETF 批量报文解析（纯函数，可单测） ────────────────────────────────

export interface ParsedTencentEtfQuote {
  symbol: string
  name: string
  price: number | null
  prevClose: number | null
  changePct: number | null
  iopv: number | null
  reportedPremiumRate: number | null
  latestNav: number | null
  turnoverWan: number | null
  marketCapYi: number | null
  tradingDate: string | null
  exchangeTime: string | null
  suspended: boolean
}

/**
 * 解析腾讯 qt.gtimg.cn ETF 批量行情报文：
 * f[1]=名称, f[3]=现价, f[4]=昨收, f[5]=今开, f[6]=成交量(手),
 * f[30]=交易所时间, f[37]=成交额(万元), f[45]=流通市值/规模(亿元),
 * f[77]=交易所溢价率(%), f[78]=IOPV, f[81]=最新公布单位净值。
 */
export function parseTencentQdiiBatch(text: string): Map<string, ParsedTencentEtfQuote> {
  const out = new Map<string, ParsedTencentEtfQuote>()
  for (const match of text.matchAll(/v_(sh|sz)(\d{6})="([^"]*)"/gi)) {
    const symbol = match[2]
    const f = match[3].split('~')
    if (f.length < 32) continue
    const name = (f[1] ?? '').trim() || symbol
    const price = toFinitePositive(f[3])
    const prevClose = toFinitePositive(f[4])
    const open = toFiniteNumber(f[5])
    const volume = toFiniteNumber(f[6])
    const exchangeTime = f[30]?.trim() || null
    const tradingDate = parseTencentDate(exchangeTime)
    const turnoverWan = toFiniteNumber(f[37])
    const marketCapYi = toFinitePositive(f[45])
    const reportedPremiumPct = toFiniteNumber(f[77])
    const iopv = toFinitePositive(f[78])
    const latestNav = toFinitePositive(f[81])
    const suspended = open === 0 && volume === 0

    out.set(symbol, {
      symbol,
      name,
      price,
      prevClose,
      changePct: price != null && prevClose != null ? price / prevClose - 1 : null,
      iopv,
      reportedPremiumRate: reportedPremiumPct != null ? reportedPremiumPct / 100 : null,
      latestNav,
      turnoverWan: turnoverWan != null && turnoverWan >= 0 ? turnoverWan : null,
      marketCapYi,
      tradingDate,
      exchangeTime,
      suspended,
    })
  }
  return out
}

// ── 2. 新浪美股期货 + 现货收盘日解析（纯函数，可单测） ────────────────────────

export function parseSinaUsFuturesBatch(text: string): {
  nq: UsFuturesQuote
  es: UsFuturesQuote
} {
  const spotDateFor = (key: 'gb_ndx' | 'gb_inx'): string | null => {
    const m = text.match(new RegExp(`hq_str_${key}="([^"]*)"`))
    if (!m) return null
    const f = m[1].split(',')
    const session = parseSinaUsSessionTime(f[25], f[29], f[3])
    return session ? session.slice(0, 10) : null
  }

  const parseFuture = (
    key: 'hf_NQ' | 'hf_ES',
    symbol: 'NQ' | 'ES',
    label: string,
    spotTradingDate: string | null,
  ): UsFuturesQuote => {
    const m = text.match(new RegExp(`hq_str_${key}="([^"]*)"`))
    if (!m || !m[1]) {
      return {
        symbol,
        label,
        price: null,
        prevSettle: null,
        changePct: null,
        tradingDate: null,
        spotTradingDate,
        updatedAt: null,
        source: 'UNAVAILABLE',
        error: '期指报文缺失',
      }
    }
    const f = m[1].split(',')
    const price = toFinitePositive(f[0])
    const prevSettle = toFinitePositive(f[7]) ?? toFinitePositive(f[8])
    const timePart = (f[6] ?? '').trim()
    const datePart = (f[12] ?? '').trim()
    const tradingDate = /^\d{4}-\d{2}-\d{2}$/.test(datePart) ? datePart : null
    let updatedAt: string | null = null
    if (tradingDate && /^\d{2}:\d{2}:\d{2}$/.test(timePart)) {
      const parsed = new Date(`${tradingDate}T${timePart}+08:00`)
      if (Number.isFinite(parsed.getTime())) updatedAt = parsed.toISOString()
    }
    if (price == null || prevSettle == null) {
      return {
        symbol,
        label,
        price,
        prevSettle,
        changePct: null,
        tradingDate,
        spotTradingDate,
        updatedAt,
        source: 'UNAVAILABLE',
        error: '期指数值无效',
      }
    }
    return {
      symbol,
      label,
      price,
      prevSettle,
      changePct: price / prevSettle - 1,
      tradingDate,
      spotTradingDate,
      updatedAt,
      source: 'SINA',
    }
  }

  const ndxSpotDate = spotDateFor('gb_ndx')
  const spxSpotDate = spotDateFor('gb_inx')
  return {
    nq: parseFuture('hf_NQ', 'NQ', '纳斯达克100期货 (NQ)', ndxSpotDate),
    es: parseFuture('hf_ES', 'ES', '标普500期货 (ES)', spxSpotDate),
  }
}

async function fetchTencentQdiiBatch(symbols: string[]): Promise<Map<string, ParsedTencentEtfQuote>> {
  const codes = symbols
    .map((s) => {
      const pre = exchangePrefix(s)
      return pre ? `${pre}${s}` : null
    })
    .filter((c): c is string => c != null)
  const out = new Map<string, ParsedTencentEtfQuote>()
  for (let i = 0; i < codes.length; i += 35) {
    const chunk = codes.slice(i, i + 35)
    const started = Date.now()
    try {
      const res = await fetch(`https://qt.gtimg.cn/q=${chunk.join(',')}`, {
        signal: AbortSignal.timeout(8000),
        cache: 'no-store',
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const text = decodeGbk(await res.arrayBuffer())
      recordRequest('qdii:tencent', true, Date.now() - started, undefined, 'qdii')
      for (const [k, v] of parseTencentQdiiBatch(text)) out.set(k, v)
    } catch (err) {
      recordRequest(
        'qdii:tencent',
        false,
        Date.now() - started,
        err instanceof Error ? err.message : '请求失败',
        'qdii',
      )
    }
  }
  return out
}

async function fetchSinaUsFutures(): Promise<{ nq: UsFuturesQuote; es: UsFuturesQuote }> {
  const started = Date.now()
  try {
    const res = await fetch('https://hq.sinajs.cn/list=hf_NQ,hf_ES,gb_ndx,gb_inx', {
      headers: SINA_HEADERS,
      signal: AbortSignal.timeout(7000),
      cache: 'no-store',
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const text = decodeGbk(await res.arrayBuffer())
    recordRequest('qdii:sina-futures', true, Date.now() - started, undefined, 'qdii')
    return parseSinaUsFuturesBatch(text)
  } catch (err) {
    const msg = err instanceof Error ? err.message : '期货源不可用'
    recordRequest('qdii:sina-futures', false, Date.now() - started, msg, 'qdii')
    const empty = (symbol: 'NQ' | 'ES', label: string): UsFuturesQuote => ({
      symbol,
      label,
      price: null,
      prevSettle: null,
      changePct: null,
      tradingDate: null,
      spotTradingDate: null,
      updatedAt: null,
      source: 'UNAVAILABLE',
      error: msg,
    })
    return {
      nq: empty('NQ', '纳斯达克100期货 (NQ)'),
      es: empty('ES', '标普500期货 (ES)'),
    }
  }
}

// ── 3. 模拟环境确定性数据（仅 MARKET_PROVIDER=simulated / E2E） ────────────────

function buildSimulatedSnapshot(customWatchlist: QdiiCustomWatchItem[]): QdiiPremiumRawSnapshot {
  const nowIso = new Date().toISOString()
  const today = nowIso.slice(0, 10)
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)

  const simSpec: Record<string, { price: number; prev: number; iopv: number; nav: number; amt: number; cap: number }> = {
    '513100': { price: 2.048, prev: 2.012, iopv: 1.852, nav: 1.835, amt: 52800, cap: 215.4 },
    '159941': { price: 1.518, prev: 1.495, iopv: 1.388, nav: 1.372, amt: 128400, cap: 376.1 },
    '513300': { price: 2.548, prev: 2.512, iopv: 2.318, nav: 2.291, amt: 48600, cap: 152.4 },
    '159632': { price: 2.248, prev: 2.220, iopv: 2.110, nav: 2.085, amt: 35200, cap: 129.6 },
    '159501': { price: 1.915, prev: 1.890, iopv: 1.745, nav: 1.723, amt: 21400, cap: 152.6 },
    '159659': { price: 2.180, prev: 2.155, iopv: 2.008, nav: 1.984, amt: 26800, cap: 114.0 },
    '513110': { price: 2.238, prev: 2.215, iopv: 2.132, nav: 2.106, amt: 28900, cap: 56.8 },
    '513390': { price: 2.236, prev: 2.210, iopv: 2.084, nav: 2.058, amt: 15200, cap: 68.1 },
    '513870': { price: 1.908, prev: 1.888, iopv: 1.770, nav: 1.746, amt: 10500, cap: 33.0 },
    '513500': { price: 2.452, prev: 2.435, iopv: 2.315, nav: 2.288, amt: 31200, cap: 272.8 },
    '513650': { price: 1.825, prev: 1.812, iopv: 1.764, nav: 1.742, amt: 54200, cap: 105.8 },
    '159655': { price: 1.862, prev: 1.848, iopv: 1.782, nav: 1.761, amt: 21800, cap: 45.0 },
    '159612': { price: 1.922, prev: 1.906, iopv: 1.816, nav: 1.794, amt: 3100, cap: 10.2 },
  }

  const etfs: QdiiEtfQuoteRaw[] = DEFAULT_QDII_ETFS.map((entry) => {
    const s = simSpec[entry.symbol]
    const prem = s.price / s.iopv - 1
    return {
      symbol: entry.symbol,
      name: entry.fallbackName,
      indexGroup: entry.indexGroup,
      isDefault: true,
      price: s.price,
      prevClose: s.prev,
      changePct: s.price / s.prev - 1,
      iopv: s.iopv,
      reportedPremiumRate: prem,
      latestNav: s.nav,
      latestNavDate: yesterday,
      turnoverWan: s.amt,
      marketCapYi: s.cap,
      tradingDate: today,
      exchangeTime: `${today} 15:00:00`,
      suspended: false,
      source: 'SIMULATED',
    }
  })

  for (const item of customWatchlist) {
    if (DEFAULT_QDII_SYMBOL_SET.has(item.symbol)) continue
    const seed = Number(item.symbol.slice(-3)) || 100
    const iopv = Math.round((1.4 + (seed % 80) * 0.01) * 1000) / 1000
    const price = Math.round(iopv * (1.02 + (seed % 5) * 0.01) * 1000) / 1000
    etfs.push({
      symbol: item.symbol,
      name: `自定义ETF ${item.symbol}`,
      indexGroup: item.group,
      isDefault: false,
      price,
      prevClose: Math.round(price * 0.992 * 1000) / 1000,
      changePct: 0.008,
      iopv,
      reportedPremiumRate: price / iopv - 1,
      latestNav: Math.round(iopv * 0.99 * 1000) / 1000,
      latestNavDate: yesterday,
      turnoverWan: 8600,
      marketCapYi: 24.5,
      tradingDate: today,
      exchangeTime: `${today} 15:00:00`,
      suspended: false,
      source: 'SIMULATED',
    })
  }

  return {
    fetchedAt: nowIso,
    simulated: true,
    futures: {
      nq: {
        symbol: 'NQ',
        label: '纳斯达克100期货 (NQ)',
        price: 21450,
        prevSettle: 21310,
        changePct: 21450 / 21310 - 1,
        tradingDate: today,
        spotTradingDate: yesterday,
        updatedAt: nowIso,
        source: 'SIMULATED',
      },
      es: {
        symbol: 'ES',
        label: '标普500期货 (ES)',
        price: 6045,
        prevSettle: 6024,
        changePct: 6045 / 6024 - 1,
        tradingDate: today,
        spotTradingDate: yesterday,
        updatedAt: nowIso,
        source: 'SIMULATED',
      },
    },
    etfs,
  }
}

// ── 4. 主入口：加载 QDII 实时溢价快照 ────────────────────────────────────────

export async function loadQdiiPremiumSnapshot(options?: {
  customWatchlist?: QdiiCustomWatchItem[]
  force?: boolean
}): Promise<QdiiPremiumRawSnapshot> {
  const customWatchlist = options?.customWatchlist ?? []
  const force = options?.force === true

  if (providerChain().every((p) => p === simulatedProvider)) {
    return buildSimulatedSnapshot(customWatchlist)
  }

  const customKey = customWatchlist
    .map((c) => `${c.symbol}:${c.group}`)
    .sort()
    .join(',')
  const cacheKey = customKey || '__default__'

  cacheState.snapshots ??= {}
  cacheState.pending ??= {}

  const ttl = isCnMarketHours() ? INTRADAY_TTL_MS : OFF_HOURS_TTL_MS
  const cached = cacheState.snapshots[cacheKey]
  if (!force && cached && Date.now() - cached.at < ttl) {
    return cached.value
  }
  const pendingTask = cacheState.pending[cacheKey]
  if (!force && pendingTask) {
    return pendingTask
  }

  const task = (async (): Promise<QdiiPremiumRawSnapshot> => {
    const entries: Array<{ symbol: string; fallbackName: string; indexGroup: QdiiIndexGroup; isDefault: boolean }> = [
      ...DEFAULT_QDII_ETFS.map((e) => ({
        symbol: e.symbol,
        fallbackName: e.fallbackName,
        indexGroup: e.indexGroup,
        isDefault: true,
      })),
      ...customWatchlist
        .filter((c) => /^\d{6}$/.test(c.symbol) && !DEFAULT_QDII_SYMBOL_SET.has(c.symbol))
        .map((c) => ({
          symbol: c.symbol,
          fallbackName: c.symbol,
          indexGroup: c.group,
          isDefault: false,
        })),
    ]

    const [quotesMap, futures] = await Promise.all([
      fetchTencentQdiiBatch(entries.map((e) => e.symbol)),
      fetchSinaUsFutures(),
    ])

    const etfs: QdiiEtfQuoteRaw[] = entries.map((entry) => {
      const q = quotesMap.get(entry.symbol)
      if (!q) {
        return {
          symbol: entry.symbol,
          name: entry.fallbackName,
          indexGroup: entry.indexGroup,
          isDefault: entry.isDefault,
          price: null,
          prevClose: null,
          changePct: null,
          iopv: null,
          reportedPremiumRate: null,
          latestNav: null,
          latestNavDate: null,
          turnoverWan: null,
          marketCapYi: null,
          tradingDate: null,
          exchangeTime: null,
          suspended: false,
          source: 'UNAVAILABLE',
          error: '行情暂不可用',
        }
      }
      const resolvedGroup: QdiiIndexGroup =
        entry.isDefault || entry.indexGroup !== 'CUSTOM'
          ? entry.indexGroup
          : inferQdiiGroupFromName(q.name)
      return {
        symbol: entry.symbol,
        name: q.name,
        indexGroup: resolvedGroup,
        isDefault: entry.isDefault,
        price: q.price,
        prevClose: q.prevClose,
        changePct: q.changePct,
        iopv: q.iopv,
        reportedPremiumRate: q.reportedPremiumRate,
        latestNav: q.latestNav,
        latestNavDate: null,
        turnoverWan: q.turnoverWan,
        marketCapYi: q.marketCapYi,
        tradingDate: q.tradingDate,
        exchangeTime: q.exchangeTime,
        suspended: q.suspended,
        source: 'TENCENT',
      }
    })

    const snap: QdiiPremiumRawSnapshot = {
      fetchedAt: new Date().toISOString(),
      simulated: false,
      futures,
      etfs,
    }
    cacheState.snapshots![cacheKey] = { at: Date.now(), value: snap }
    return snap
  })().finally(() => {
    delete cacheState.pending![cacheKey]
  })

  cacheState.pending[cacheKey] = task
  return task
}

// ── 5. 看盘页轻量徽标辅助（仅对已持有的默认/关注 QDII ETF 透出，失败静默降级） ──

export interface WatchQdiiBadge {
  symbol: string
  iopvPremiumRate: number | null
  effectivePremiumRate: number | null
  futuresApplied: boolean
  suspended: boolean
}

export async function loadWatchQdiiBadges(
  heldSymbols: string[],
  customWatchlist: QdiiCustomWatchItem[] = [],
): Promise<Record<string, WatchQdiiBadge>> {
  const customSet = new Set(customWatchlist.map((c) => c.symbol))
  const relevant = heldSymbols.filter((s) => DEFAULT_QDII_SYMBOL_SET.has(s) || customSet.has(s))
  if (relevant.length === 0) return {}

  try {
    const snap = await loadQdiiPremiumSnapshot({ customWatchlist })
    const out: Record<string, WatchQdiiBadge> = {}
    for (const etf of snap.etfs) {
      if (!relevant.includes(etf.symbol)) continue
      const iopvPremiumRate =
        etf.price != null && etf.iopv != null && etf.iopv > 0
          ? etf.price / etf.iopv - 1
          : etf.reportedPremiumRate
      const futures = etf.indexGroup === 'NDX' ? snap.futures.nq : etf.indexGroup === 'SP500' ? snap.futures.es : null
      const canApplyFutures =
        !etf.suspended &&
        etf.price != null &&
        etf.iopv != null &&
        etf.iopv > 0 &&
        futures?.changePct != null &&
        futures.source !== 'UNAVAILABLE' &&
        Boolean(
          (futures.tradingDate && futures.spotTradingDate && futures.tradingDate > futures.spotTradingDate) ||
            (!futures.spotTradingDate && futures.tradingDate && etf.tradingDate && futures.tradingDate >= etf.tradingDate),
        )
      const effectivePremiumRate =
        canApplyFutures && etf.price != null && etf.iopv != null && futures?.changePct != null
          ? etf.price / (etf.iopv * (1 + futures.changePct)) - 1
          : iopvPremiumRate
      out[etf.symbol] = {
        symbol: etf.symbol,
        iopvPremiumRate,
        effectivePremiumRate,
        futuresApplied: canApplyFutures,
        suspended: etf.suspended,
      }
    }
    return out
  } catch {
    return {}
  }
}

// ── 6. 1 年历史溢价率拉取（东财不复权日 K + 东财官方净值） ─────────────────────

async function fetchUnadjustedEtfDailyBars(symbol: string, lookbackDays = 400): Promise<HistoricalPriceBar[]> {
  const secid = secidFor(symbol, 'EXCHANGE')
  if (!secid) throw new Error(`不支持该 ETF 代码：${symbol}`)
  const to = new Date()
  const from = new Date(to.getTime() - lookbackDays * 86_400_000)
  const fmt = (d: Date) =>
    `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`
  const url =
    `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${secid}` +
    `&fields1=f1,f2,f3,f4,f5&fields2=f51,f52,f53,f54,f55,f56&klt=101&fqt=0&beg=${fmt(from)}&end=${fmt(to)}`
  const started = Date.now()
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000), cache: 'no-store' })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const json = (await res.json()) as { data?: { klines?: string[] } }
    const klines = json.data?.klines ?? []
    recordRequest('qdii:em-kline-raw', true, Date.now() - started, undefined, 'qdii')
    const out: HistoricalPriceBar[] = []
    for (const row of klines) {
      const [date, , closeRaw] = row.split(',')
      const close = Number(closeRaw)
      if (/^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(close) && close > 0) {
        out.push({ date, close })
      }
    }
    return out
  } catch (err) {
    recordRequest(
      'qdii:em-kline-raw',
      false,
      Date.now() - started,
      err instanceof Error ? err.message : 'K 线获取失败',
      'qdii',
    )
    throw err
  }
}

function buildSimulatedHistoricalRaw(symbol: string): { bars: HistoricalPriceBar[]; navs: HistoricalNavPoint[] } {
  const bars: HistoricalPriceBar[] = []
  const navs: HistoricalNavPoint[] = []
  const seed = Number(symbol.slice(-3)) || 100
  const baseNav = 1.5 + (seed % 7) * 0.12
  const basePrem = symbol.startsWith('5135') || symbol.startsWith('159655') || symbol.startsWith('159612') ? 0.045 : 0.075
  const now = Date.now()
  let prevNav = baseNav

  for (let i = 320; i >= 0; i--) {
    const d = new Date(now - i * 86_400_000)
    const dow = d.getUTCDay()
    if (dow === 0 || dow === 6) continue
    const date = d.toISOString().slice(0, 10)
    const nav = Math.round((baseNav + (320 - i) * 0.0012 + Math.sin(i / 18) * 0.08) * 10000) / 10000
    const prem = Math.max(-0.01, basePrem + Math.sin(i / 22 + seed) * 0.035 + (i < 40 ? 0.025 : 0))
    const close = Math.round(prevNav * (1 + prem) * 1000) / 1000
    navs.push({ date, nav })
    bars.push({ date, close })
    prevNav = nav
  }
  return { bars, navs }
}

export async function loadQdiiHistoricalPremium(
  symbol: string,
  options?: {
    isUsCrossTimezone?: boolean
    currentPremiumRate?: number | null
    trades?: QdiiTradeMarker[]
    force?: boolean
  },
): Promise<QdiiHistoricalPremiumResult> {
  const clean = symbol.trim()
  if (!/^\d{6}$/.test(clean)) {
    throw new Error(`无效的 6 位 ETF 代码：${symbol}`)
  }

  if (providerChain().every((p) => p === simulatedProvider)) {
    const sim = buildSimulatedHistoricalRaw(clean)
    return computeHistoricalPremiumSeries(clean, sim.bars, sim.navs, {
      isUsCrossTimezone: options?.isUsCrossTimezone ?? true,
      currentPremiumRate: options?.currentPremiumRate,
      trades: options?.trades,
    })
  }

  cacheState.history ??= {}
  const cached = cacheState.history[clean]
  let bars: HistoricalPriceBar[]
  let navs: HistoricalNavPoint[]

  if (!options?.force && cached && Date.now() - cached.at < HISTORY_TTL_MS) {
    bars = cached.value.bars
    navs = cached.value.navs
  } else {
    const [rawBars, rawNavs] = await Promise.all([
      fetchUnadjustedEtfDailyBars(clean, 400),
      fetchNavSeries(clean),
    ])
    bars = rawBars
    navs = rawNavs
      .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y) && p.y > 0)
      .map((p) => ({ date: cnDayKey(new Date(p.x)), nav: p.y }))
    cacheState.history[clean] = { at: Date.now(), value: { bars, navs } }
  }

  return computeHistoricalPremiumSeries(clean, bars, navs, {
    isUsCrossTimezone: options?.isUsCrossTimezone ?? true,
    currentPremiumRate: options?.currentPremiumRate,
    trades: options?.trades,
  })
}
