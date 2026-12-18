// 市场温度计服务端数据采集与分层缓存：
// 1. Yahoo Finance 日线（VXN/VIX/GVZ 降级 CBOE 官方 CSV）：恐慌指数与美/港主流宽基近 1 年日 K。
// 2. 宏观水位（东财 + 新浪主源，Yahoo 兜底）：10Y 美债收益率与美元指数 DXY 实时读数及近 1 年日线。
// 3. CNN Fear & Greed Index：美股恐贪综合指数、7 大子指标与近 1 年历史曲线。
// 4. 蛋卷指数估值（danjuanapp）：A 股/港股/美股宽基 PE/PB 历史百分位与股息率（日频缓存 6 小时）。
// 5. 东财日 K：A 股宽基（1 年）与上金所 Au99.99（3 年）收盘价。
// 任意外部源失败均独立降级，不阻塞页面、不伪造数据。

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { recordRequest } from './cache'
import { eastmoneyKlineProvider } from './eastmoney-kline'
import { providerChain, simulatedProvider } from './index'

const execFileAsync = promisify(execFile)

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

export interface DailyClosePoint {
  date: string
  close: number
}

export interface MarketDailySnapshot {
  symbol: string
  label: string
  latest: number | null
  prevClose: number | null
  changePct: number | null
  asOf: string | null
  points: DailyClosePoint[]
  source: string
  error?: string
}

export interface CnnSubIndicator {
  key: string
  label: string
  score: number | null
  rating: string | null
  latestValue: number | null
}

export interface CnnFearGreedData {
  score: number | null
  rating: string | null
  previousClose: number | null
  previous1Week: number | null
  previous1Month: number | null
  previous1Year: number | null
  updatedAt: string | null
  history: Array<{ date: string; score: number }>
  indicators: CnnSubIndicator[]
  source: 'CNN' | 'SYNTHETIC_FALLBACK' | 'UNAVAILABLE'
  error?: string
}

export interface IndexValuationItem {
  code: string
  name: string
  pe: number | null
  pePercentile: number | null // 0..1
  pb: number | null
  pbPercentile: number | null // 0..1
  dividendYield: number | null // 0..1
  roe: number | null
  evaType: 'low' | 'mid' | 'high' | null
  updatedAt: string | null
}

export interface GlobalMarketThermometerRaw {
  fetchedAt: string
  simulated: boolean
  gauges: {
    vxn: MarketDailySnapshot
    vix: MarketDailySnapshot
    gvz: MarketDailySnapshot
    tnx: MarketDailySnapshot
    dxy: MarketDailySnapshot
  }
  cnn: CnnFearGreedData
  indices: Record<string, MarketDailySnapshot>
  valuations: Record<string, IndexValuationItem>
  valuationSource: 'DANJUAN' | 'UNAVAILABLE'
}

// ── 进程级分层缓存（兼容 next dev 热更） ──────────────────────────────────────

interface CacheSlot<T> {
  at: number
  value: T
}

interface ThermometerCacheState {
  snapshot?: CacheSlot<GlobalMarketThermometerRaw>
  valuations?: CacheSlot<{ map: Record<string, IndexValuationItem>; source: 'DANJUAN' | 'UNAVAILABLE' }>
  lastGoodSnapshots?: Record<string, CacheSlot<MarketDailySnapshot>>
  lastGoodCnn?: CacheSlot<CnnFearGreedData>
  pending?: Promise<GlobalMarketThermometerRaw>
}

const globalForThermometer = globalThis as unknown as { __portfolioThermometerCache?: ThermometerCacheState }
const cacheState: ThermometerCacheState = globalForThermometer.__portfolioThermometerCache ?? {}
globalForThermometer.__portfolioThermometerCache = cacheState

const SNAPSHOT_TTL_MS = 15 * 60 * 1000 // 15 分钟
const PARTIAL_FAILURE_TTL_MS = 60 * 1000 // 部分数据源失败时 1 分钟后允许自动重试
const STALE_FALLBACK_TTL_MS = 24 * 60 * 60 * 1000 // 单指标保底缓存 24 小时
const VALUATION_TTL_MS = 6 * 60 * 60 * 1000 // 6 小时

class HttpStatusError extends Error {
  status: number
  constructor(status: number, message?: string) {
    super(message ?? (status === 429 ? '数据源限流，请稍后重试' : `HTTP ${status}`))
    this.name = 'HttpStatusError'
    this.status = status
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isRateLimitedText(text: string): boolean {
  return /too many requests/i.test(text)
}

function formatFetchError(err: unknown): string {
  if (err instanceof HttpStatusError) return err.message
  if (err instanceof Error) {
    if (isRateLimitedText(err.message) || /Edge:\s*Too/i.test(err.message)) {
      return '数据源限流，请稍后重试'
    }
    if (/Unexpected token|not valid JSON/i.test(err.message)) {
      return '数据源返回格式异常'
    }
    return err.message
  }
  return '数据获取失败'
}

function thermometerProviderKey(url: string): string {
  try {
    const host = new URL(url).hostname.toLowerCase()
    if (host.includes('yahoo')) return 'thermometer:yahoo'
    if (host.includes('cboe')) return 'thermometer:cboe'
    if (host.includes('cnn')) return 'thermometer:cnn'
    if (host.includes('eastmoney')) return 'thermometer:eastmoney'
    if (host.includes('sina')) return 'thermometer:sina'
    if (host.includes('danjuan')) return 'thermometer:danjuan'
    return `thermometer:${host}`
  } catch {
    return 'thermometer:unknown'
  }
}

export function thermometerHealth(): {
  cached: boolean
  updatedAt: string | null
  degradedSources: string[]
} {
  const snap = cacheState.snapshot?.value
  if (!snap) return { cached: false, updatedAt: null, degradedSources: [] }
  const degraded: string[] = []
  if (snap.gauges.vxn.source === 'UNAVAILABLE' || snap.gauges.vxn.error) degraded.push('VXN')
  if (snap.gauges.vix.source === 'UNAVAILABLE' || snap.gauges.vix.error) degraded.push('VIX')
  if (snap.gauges.gvz.source === 'UNAVAILABLE' || snap.gauges.gvz.error) degraded.push('GVZ')
  if (snap.gauges.tnx.source === 'UNAVAILABLE' || snap.gauges.tnx.error) degraded.push('10Y美债')
  if (snap.gauges.dxy.source === 'UNAVAILABLE' || snap.gauges.dxy.error) degraded.push('美元指数')
  if (snap.cnn.source === 'UNAVAILABLE' || snap.cnn.error) degraded.push('CNN恐贪')
  if (snap.valuationSource === 'UNAVAILABLE') degraded.push('宽基估值')
  return {
    cached: true,
    updatedAt: snap.fetchedAt,
    degradedSources: degraded,
  }
}

async function fetchTextWithCurlFallback(
  url: string,
  headers: Record<string, string>,
  timeoutMs = 8000,
): Promise<string> {
  const started = Date.now()
  const providerKey = thermometerProviderKey(url)
  try {
    const res = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(timeoutMs),
      cache: 'no-store',
    })
    if (res.status === 429) {
      throw new HttpStatusError(429)
    }
    if (!res.ok) {
      throw new HttpStatusError(res.status)
    }
    const text = await res.text()
    if (isRateLimitedText(text)) {
      throw new HttpStatusError(429)
    }
    recordRequest(providerKey, true, Date.now() - started, undefined, 'thermometer')
    return text
  } catch (err) {
    // 遇到 429 限流不立刻用 curl 二次撞击，交由上层退避重试或切换数据源
    if (err instanceof HttpStatusError && err.status === 429) {
      recordRequest(providerKey, false, Date.now() - started, formatFetchError(err), 'thermometer')
      throw err
    }
    try {
      const curlArgs = ['-sSL', '--max-time', String(Math.ceil(timeoutMs / 1000)), '-w', '\n%{http_code}']
      for (const [k, v] of Object.entries(headers)) {
        curlArgs.push('-H', `${k}: ${v}`)
      }
      curlArgs.push(url)
      const { stdout } = await execFileAsync('curl', curlArgs, { maxBuffer: 8 * 1024 * 1024 })
      const lastNl = stdout.lastIndexOf('\n')
      const body = lastNl >= 0 ? stdout.slice(0, lastNl) : stdout
      const statusCode = lastNl >= 0 ? Number(stdout.slice(lastNl + 1).trim()) : 200
      if (statusCode === 429 || isRateLimitedText(body)) {
        throw new HttpStatusError(429)
      }
      if (Number.isFinite(statusCode) && statusCode >= 400) {
        throw new HttpStatusError(statusCode)
      }
      recordRequest(providerKey, true, Date.now() - started, undefined, 'thermometer')
      return body
    } catch (curlErr) {
      recordRequest(providerKey, false, Date.now() - started, formatFetchError(curlErr), 'thermometer')
      throw curlErr
    }
  }
}

async function fetchJsonWithCurlFallback<T>(url: string, headers: Record<string, string>, timeoutMs = 8000): Promise<T> {
  const text = await fetchTextWithCurlFallback(url, headers, timeoutMs)
  try {
    return JSON.parse(text) as T
  } catch {
    if (isRateLimitedText(text)) {
      throw new HttpStatusError(429)
    }
    throw new Error('数据源返回格式异常')
  }
}

// ── 1. Yahoo Finance 1Y 日线 ──────────────────────────────────────────────────

interface YahooChartJson {
  chart?: {
    result?: Array<{
      meta?: {
        regularMarketPrice?: number
        regularMarketTime?: number
        previousClose?: number
        chartPreviousClose?: number
      }
      timestamp?: number[]
      indicators?: {
        quote?: Array<{
          close?: Array<number | null>
        }>
      }
    }>
  }
}

export function parseYahooDailySnapshot(
  json: YahooChartJson,
  symbol: string,
  label: string,
): MarketDailySnapshot {
  const result = json.chart?.result?.[0]
  const timestamps = result?.timestamp ?? []
  const closes = result?.indicators?.quote?.[0]?.close ?? []
  const byDate = new Map<string, number>()

  for (let i = 0; i < Math.min(timestamps.length, closes.length); i++) {
    const c = closes[i]
    const ts = timestamps[i]
    if (c == null || !Number.isFinite(c) || c <= 0 || !Number.isFinite(ts)) continue
    const date = new Date(ts * 1000).toISOString().slice(0, 10)
    byDate.set(date, c)
  }

  const points: DailyClosePoint[] = [...byDate.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, close]) => ({ date, close }))

  const meta = result?.meta
  const metaPrice = typeof meta?.regularMarketPrice === 'number' && Number.isFinite(meta.regularMarketPrice) && meta.regularMarketPrice > 0
    ? meta.regularMarketPrice
    : null
  const latest = metaPrice ?? (points.length > 0 ? points[points.length - 1].close : null)
  const prevFromPoints = points.length >= 2 ? points[points.length - 2].close : null
  const prevClose =
    (typeof meta?.previousClose === 'number' && Number.isFinite(meta.previousClose) && meta.previousClose > 0
      ? meta.previousClose
      : null) ?? prevFromPoints

  const changePct = latest != null && prevClose != null && prevClose > 0 ? latest / prevClose - 1 : null
  const asOf =
    typeof meta?.regularMarketTime === 'number' && meta.regularMarketTime > 0
      ? new Date(meta.regularMarketTime * 1000).toISOString()
      : points.length > 0
        ? `${points[points.length - 1].date}T00:00:00.000Z`
        : null

  return {
    symbol,
    label,
    latest,
    prevClose,
    changePct,
    asOf,
    points,
    source: 'YAHOO',
  }
}

const YAHOO_HOSTS = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'] as const
const YAHOO_UAS = [
  'Mozilla/5.0',
  BROWSER_UA,
] as const

const CBOE_HISTORY_URLS: Record<string, string> = {
  '^VXN': 'https://cdn.cboe.com/api/global/us_indices/daily_prices/VXN_History.csv',
  '^VIX': 'https://cdn.cboe.com/api/global/us_indices/daily_prices/VIX_History.csv',
  '^GVZ': 'https://cdn.cboe.com/api/global/us_indices/daily_prices/GVZ_History.csv',
}

function normalizeCboeDate(raw: string): string | null {
  const s = raw.trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
  if (!m) return null
  const [, mm, dd, yyyy] = m
  return `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}`
}

/** 解析 CBOE 官方日线 CSV（支持 DATE,OPEN,HIGH,LOW,CLOSE 与 DATE,GVZ 两种格式） */
export function parseCboeDailyCsv(
  csv: string,
  symbol: string,
  label: string,
  maxPoints = 270,
): MarketDailySnapshot {
  const lines = csv.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  if (lines.length < 2) {
    return {
      symbol,
      label,
      latest: null,
      prevClose: null,
      changePct: null,
      asOf: null,
      points: [],
      source: 'CBOE',
      error: 'CBOE 无有效收盘数据',
    }
  }

  const headers = lines[0].split(',').map((h) => h.trim().toUpperCase())
  const dateIdx = Math.max(0, headers.indexOf('DATE'))
  const closeHeaderIdx = headers.indexOf('CLOSE')
  const closeIdx = closeHeaderIdx >= 0 ? closeHeaderIdx : headers.length - 1

  const byDate = new Map<string, number>()
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',')
    if (cols.length <= Math.max(dateIdx, closeIdx)) continue
    const date = normalizeCboeDate(cols[dateIdx])
    const close = Number(cols[closeIdx])
    if (!date || !Number.isFinite(close) || close <= 0) continue
    byDate.set(date, close)
  }

  const sorted = [...byDate.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, close]) => ({ date, close }))
  const points = maxPoints > 0 && sorted.length > maxPoints ? sorted.slice(-maxPoints) : sorted

  const latest = points.length > 0 ? points[points.length - 1].close : null
  const prevClose = points.length >= 2 ? points[points.length - 2].close : null
  const changePct = latest != null && prevClose != null && prevClose > 0 ? latest / prevClose - 1 : null
  const asOf = points.length > 0 ? `${points[points.length - 1].date}T00:00:00.000Z` : null

  return {
    symbol,
    label,
    latest,
    prevClose,
    changePct,
    asOf,
    points,
    source: 'CBOE',
  }
}

async function fetchCboeDaily(symbol: string, label: string): Promise<MarketDailySnapshot | null> {
  const url = CBOE_HISTORY_URLS[symbol]
  if (!url) return null
  try {
    const csv = await fetchTextWithCurlFallback(url, { 'User-Agent': BROWSER_UA }, 10_000)
    const parsed = parseCboeDailyCsv(csv, symbol, label)
    if (parsed.latest == null && parsed.points.length === 0) return null
    return parsed
  } catch {
    return null
  }
}

async function fetchYahooDaily(symbol: string, label: string): Promise<MarketDailySnapshot> {
  let lastErr: unknown = null
  const maxAttempts = 2

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const host = YAHOO_HOSTS[attempt % YAHOO_HOSTS.length]
    const ua = YAHOO_UAS[attempt % YAHOO_UAS.length]
    const url = `https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=1y`
    try {
      const json = await fetchJsonWithCurlFallback<YahooChartJson>(url, { 'User-Agent': ua }, 8000)
      const parsed = parseYahooDailySnapshot(json, symbol, label)
      if (parsed.latest == null && parsed.points.length === 0) {
        throw new Error('无有效收盘数据')
      }
      return parsed
    } catch (err) {
      lastErr = err
      if (attempt < maxAttempts - 1) {
        await sleep(err instanceof HttpStatusError && err.status === 429 ? 650 * (attempt + 1) : 250)
      }
    }
  }

  // Yahoo 失败或限流时，VXN / VIX / GVZ 自动无缝降级至 CBOE 官方日线 CSV
  const cboeFallback = await fetchCboeDaily(symbol, label)
  if (cboeFallback) {
    return cboeFallback
  }

  return {
    symbol,
    label,
    latest: null,
    prevClose: null,
    changePct: null,
    asOf: null,
    points: [],
    source: 'YAHOO',
    error: formatFetchError(lastErr),
  }
}

// ── 2. 东财 A 股宽基与黄金日 K ────────────────────────────────────────────────

async function fetchEastmoneyDaily(symbol: string, label: string, lookbackDays = 400): Promise<MarketDailySnapshot> {
  try {
    const to = new Date()
    const from = new Date(to.getTime() - lookbackDays * 86_400_000)
    const bars = await eastmoneyKlineProvider.history(symbol, from, to, symbol === 'AU9999' ? 'AUTO' : 'EXCHANGE')
    const points = bars
      .filter((b) => Number.isFinite(b.close) && b.close > 0)
      .map((b) => ({ date: b.date.toISOString().slice(0, 10), close: b.close }))
      .sort((a, b) => a.date.localeCompare(b.date))
    const latest = points.length > 0 ? points[points.length - 1].close : null
    const prevClose = points.length >= 2 ? points[points.length - 2].close : null
    return {
      symbol,
      label,
      latest,
      prevClose,
      changePct: latest != null && prevClose != null && prevClose > 0 ? latest / prevClose - 1 : null,
      asOf: points.length > 0 ? `${points[points.length - 1].date}T00:00:00.000Z` : null,
      points,
      source: 'EASTMONEY',
    }
  } catch (err) {
    return {
      symbol,
      label,
      latest: null,
      prevClose: null,
      changePct: null,
      asOf: null,
      points: [],
      source: 'EASTMONEY',
      error: err instanceof Error ? err.message : '数据获取失败',
    }
  }
}

// ── 2b. 宏观水位：10Y 美债（东财主源）与美元指数 DXY（新浪/东财双源），均以 Yahoo 兜底 ──

interface EastmoneyMacroQuotePayload {
  data?: {
    f43?: number | string
    f58?: string
    f60?: number | string
    f86?: number | string
  } | null
}

interface EastmoneyTreasuryPayload {
  result?: {
    data?: Array<{
      SOLAR_DATE?: string
      EMG00001310?: number | string | null
    }>
  } | null
}

export interface MacroLiveQuote {
  latest: number
  prevClose: number | null
  asOf: string | null
  source: string
}

/** 解析东财 push2delay 宏观实时报价（171.US10Y / 100.UDI） */
export function parseEastmoneyMacroQuote(
  payload: EastmoneyMacroQuotePayload,
  source = 'EASTMONEY',
): MacroLiveQuote | null {
  const d = payload.data
  if (!d) return null
  const latest = typeof d.f43 === 'number' ? d.f43 : Number(d.f43)
  if (!Number.isFinite(latest) || latest <= 0) return null
  const rawPrev = typeof d.f60 === 'number' ? d.f60 : Number(d.f60)
  const prevClose = Number.isFinite(rawPrev) && rawPrev > 0 ? rawPrev : null
  const rawTs = typeof d.f86 === 'number' ? d.f86 : Number(d.f86)
  const asOf = Number.isFinite(rawTs) && rawTs > 1_000_000_000 ? new Date(rawTs * 1000).toISOString() : null
  return { latest, prevClose, asOf, source }
}

/** 解析东财数据中心 10 年期美债收益率历史日线（RPTA_WEB_TREASURYYIELD · EMG00001310） */
export function parseEastmoneyUs10yHistory(
  payload: EastmoneyTreasuryPayload,
  maxPoints = 260,
): DailyClosePoint[] {
  const rows = payload.result?.data ?? []
  const byDate = new Map<string, number>()
  for (const row of rows) {
    const rawDate = typeof row.SOLAR_DATE === 'string' ? row.SOLAR_DATE.slice(0, 10) : ''
    if (!/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) continue
    const val = typeof row.EMG00001310 === 'number' ? row.EMG00001310 : Number(row.EMG00001310)
    if (!Number.isFinite(val) || val <= 0) continue
    byDate.set(rawDate, val)
  }
  const sorted = [...byDate.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, close]) => ({ date, close }))
  return maxPoints > 0 && sorted.length > maxPoints ? sorted.slice(-maxPoints) : sorted
}

/** 解析新浪美元指数实时报价（hq.sinajs.cn/list=DINIW） */
export function parseSinaDxyQuote(text: string): MacroLiveQuote | null {
  const match = text.match(/="([^"]+)"/)
  if (!match) return null
  const f = match[1].split(',')
  const latest = Number(f[1])
  if (!Number.isFinite(latest) || latest <= 0) return null
  const rawPrev = Number(f[3])
  const prevClose = Number.isFinite(rawPrev) && rawPrev > 0 ? rawPrev : null
  const datePart = (f[10] ?? '').trim()
  const timePart = (f[0] ?? '').trim()
  let asOf: string | null = null
  if (/^\d{4}-\d{2}-\d{2}$/.test(datePart)) {
    const isoCandidate = /^\d{2}:\d{2}:\d{2}$/.test(timePart)
      ? `${datePart}T${timePart}+08:00`
      : `${datePart}T00:00:00.000Z`
    const parsed = new Date(isoCandidate)
    if (!Number.isNaN(parsed.getTime())) asOf = parsed.toISOString()
  }
  return { latest, prevClose, asOf, source: 'SINA' }
}

/** 解析新浪外汇日 K（NewForexService.getDayKLine?symbol=DINIW）：date,open,low,high,close */
export function parseSinaForexDailyKLine(text: string, maxPoints = 270): DailyClosePoint[] {
  const match = text.match(/\("([^"]+)"\)/)
  if (!match) return []
  const byDate = new Map<string, number>()
  for (const seg of match[1].split('|')) {
    const cols = seg.split(',').map((s) => s.trim())
    if (cols.length < 5) continue
    const date = cols[0]
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
    const close = Number(cols[4])
    if (!Number.isFinite(close) || close <= 0) continue
    byDate.set(date, close)
  }
  const sorted = [...byDate.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, close]) => ({ date, close }))
  return maxPoints > 0 && sorted.length > maxPoints ? sorted.slice(-maxPoints) : sorted
}

function buildMacroSnapshotFromParts(
  symbol: string,
  label: string,
  live: MacroLiveQuote | null,
  historyPoints: DailyClosePoint[],
  historySource: string,
): MarketDailySnapshot | null {
  const points = [...historyPoints]
  if (live && live.asOf) {
    const liveDate = live.asOf.slice(0, 10)
    const last = points[points.length - 1]
    if (!last || liveDate > last.date) {
      points.push({ date: liveDate, close: live.latest })
    } else if (liveDate === last.date) {
      points[points.length - 1] = { date: liveDate, close: live.latest }
    }
  }

  const latest = live?.latest ?? (points.length > 0 ? points[points.length - 1].close : null)
  if (latest == null) return null

  const prevFromPoints = points.length >= 2 ? points[points.length - 2].close : null
  const prevClose = live?.prevClose ?? prevFromPoints
  const changePct = prevClose != null && prevClose > 0 ? latest / prevClose - 1 : null
  const asOf = live?.asOf ?? (points.length > 0 ? `${points[points.length - 1].date}T00:00:00.000Z` : null)

  return {
    symbol,
    label,
    latest,
    prevClose,
    changePct,
    asOf,
    points,
    source: live?.source ?? historySource,
  }
}

async function fetchEastmoneyMacroQuote(secid: string): Promise<MacroLiveQuote | null> {
  try {
    const payload = await fetchJsonWithCurlFallback<EastmoneyMacroQuotePayload>(
      `https://push2delay.eastmoney.com/api/qt/stock/get?secid=${secid}&fltt=2&fields=f43,f58,f60,f86`,
      { 'User-Agent': BROWSER_UA, Referer: 'https://quote.eastmoney.com/' },
      6000,
    )
    return parseEastmoneyMacroQuote(payload, 'EASTMONEY')
  } catch {
    return null
  }
}

async function fetchEastmoneyUs10yHistory(): Promise<DailyClosePoint[]> {
  try {
    const payload = await fetchJsonWithCurlFallback<EastmoneyTreasuryPayload>(
      'https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPTA_WEB_TREASURYYIELD&columns=SOLAR_DATE,EMG00001310&sortColumns=SOLAR_DATE&sortTypes=-1&pageSize=260',
      { 'User-Agent': BROWSER_UA },
      7000,
    )
    return parseEastmoneyUs10yHistory(payload)
  } catch {
    return []
  }
}

async function fetchUs10ySnapshot(): Promise<MarketDailySnapshot> {
  const [live, historyPoints] = await Promise.all([
    fetchEastmoneyMacroQuote('171.US10Y'),
    fetchEastmoneyUs10yHistory(),
  ])
  const merged = buildMacroSnapshotFromParts('^TNX', '10年期美债收益率', live, historyPoints, 'EASTMONEY')
  if (merged) return merged
  return fetchYahooDaily('^TNX', '10年期美债收益率')
}

async function fetchSinaDxyQuote(): Promise<MacroLiveQuote | null> {
  try {
    const text = await fetchTextWithCurlFallback(
      'https://hq.sinajs.cn/list=DINIW',
      { 'User-Agent': BROWSER_UA, Referer: 'https://finance.sina.com.cn' },
      6000,
    )
    return parseSinaDxyQuote(text)
  } catch {
    return null
  }
}

async function fetchSinaDxyHistory(): Promise<DailyClosePoint[]> {
  try {
    const text = await fetchTextWithCurlFallback(
      'https://vip.stock.finance.sina.com.cn/forex/api/jsonp.php/var%20_x=/NewForexService.getDayKLine?symbol=DINIW',
      { 'User-Agent': BROWSER_UA, Referer: 'https://finance.sina.com.cn' },
      7000,
    )
    return parseSinaForexDailyKLine(text)
  } catch {
    return []
  }
}

async function fetchDxySnapshot(): Promise<MarketDailySnapshot> {
  const [sinaLive, emLive, historyPoints] = await Promise.all([
    fetchSinaDxyQuote(),
    fetchEastmoneyMacroQuote('100.UDI'),
    fetchSinaDxyHistory(),
  ])
  const live = sinaLive ?? emLive
  const merged = buildMacroSnapshotFromParts('DX-Y.NYB', '美元指数 (DXY)', live, historyPoints, 'SINA')
  if (merged) return merged
  return fetchYahooDaily('DX-Y.NYB', '美元指数 (DXY)')
}

// ── 3. CNN Fear & Greed Index ─────────────────────────────────────────────────

interface CnnGraphPayload {
  fear_and_greed?: {
    score?: number
    rating?: string
    timestamp?: string
    previous_close?: number
    previous_1_week?: number
    previous_1_month?: number
    previous_1_year?: number
  }
  fear_and_greed_historical?: {
    data?: Array<{ x?: number; y?: number; rating?: string }>
  }
  [key: string]: unknown
}

const CNN_SUB_SPECS: Array<{ key: string; label: string }> = [
  { key: 'market_momentum_sp500', label: '标普500动量（vs 125日均线）' },
  { key: 'stock_price_strength', label: '股价强度（52周新高/新低）' },
  { key: 'stock_price_breadth', label: '市场广度（成交量广度）' },
  { key: 'put_call_options', label: '期权情绪（Put/Call 比率）' },
  { key: 'market_volatility_vix', label: '波动率情绪（VIX vs 50日均线）' },
  { key: 'safe_haven_demand', label: '避险需求（20日股债收益差）' },
  { key: 'junk_bond_demand', label: '垃圾债利差（信用风险偏好）' },
]

export function parseCnnFearGreed(payload: CnnGraphPayload): CnnFearGreedData {
  const fg = payload.fear_and_greed
  const score = typeof fg?.score === 'number' && Number.isFinite(fg.score) ? Math.round(fg.score * 10) / 10 : null
  const rawHist = payload.fear_and_greed_historical?.data ?? []
  const byDate = new Map<string, number>()
  for (const pt of rawHist) {
    if (typeof pt.x !== 'number' || typeof pt.y !== 'number' || !Number.isFinite(pt.y)) continue
    const d = new Date(pt.x).toISOString().slice(0, 10)
    byDate.set(d, Math.round(pt.y * 10) / 10)
  }
  const history = [...byDate.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, s]) => ({ date, score: s }))

  const indicators: CnnSubIndicator[] = CNN_SUB_SPECS.map((spec) => {
    const node = payload[spec.key] as {
      score?: number
      rating?: string
      data?: Array<{ y?: number }>
    } | undefined
    const lastData = Array.isArray(node?.data) && node.data.length > 0 ? node.data[node.data.length - 1] : null
    return {
      key: spec.key,
      label: spec.label,
      score: typeof node?.score === 'number' && Number.isFinite(node.score) ? Math.round(node.score * 10) / 10 : null,
      rating: typeof node?.rating === 'string' ? node.rating : null,
      latestValue: typeof lastData?.y === 'number' && Number.isFinite(lastData.y) ? lastData.y : null,
    }
  })

  return {
    score,
    rating: typeof fg?.rating === 'string' ? fg.rating : null,
    previousClose: typeof fg?.previous_close === 'number' ? Math.round(fg.previous_close * 10) / 10 : null,
    previous1Week: typeof fg?.previous_1_week === 'number' ? Math.round(fg.previous_1_week * 10) / 10 : null,
    previous1Month: typeof fg?.previous_1_month === 'number' ? Math.round(fg.previous_1_month * 10) / 10 : null,
    previous1Year: typeof fg?.previous_1_year === 'number' ? Math.round(fg.previous_1_year * 10) / 10 : null,
    updatedAt: typeof fg?.timestamp === 'string' ? fg.timestamp : null,
    history,
    indicators,
    source: score != null ? 'CNN' : 'UNAVAILABLE',
  }
}

async function fetchCnnFearGreed(): Promise<CnnFearGreedData> {
  try {
    const payload = await fetchJsonWithCurlFallback<CnnGraphPayload>(
      'https://production.dataviz.cnn.io/index/fearandgreed/graphdata',
      {
        'User-Agent': BROWSER_UA,
        Accept: 'application/json, text/plain, */*',
        Referer: 'https://edition.cnn.com/',
      },
      7000,
    )
    const parsed = parseCnnFearGreed(payload)
    if (parsed.score == null) throw new Error('CNN 恐贪分值缺失')
    return parsed
  } catch (err) {
    return {
      score: null,
      rating: null,
      previousClose: null,
      previous1Week: null,
      previous1Month: null,
      previous1Year: null,
      updatedAt: null,
      history: [],
      indicators: [],
      source: 'UNAVAILABLE',
      error: formatFetchError(err),
    }
  }
}

// ── 4. 蛋卷指数估值（PE / PB 百分位） ─────────────────────────────────────────

interface DanjuanPayload {
  data?: {
    items?: Array<{
      index_code?: string
      name?: string
      pe?: number
      pe_percentile?: number
      pb?: number
      pb_percentile?: number
      yeild?: number
      roe?: number
      eva_type?: string
      ts?: number
    }>
  }
}

const DANJUAN_CODE_MAP: Record<string, string> = {
  SH000300: 'sh000300',
  CSI000300: 'sh000300',
  SH000905: 'sh000905',
  CSI000905: 'sh000905',
  SZ399006: 'sz399006',
  SH000688: 'sh000688',
  CSI000922: 'sh000922',
  SH000922: 'sh000922',
  HSI: '^HSI',
  HSTECH: '^HSTECH',
  NDX: '^NDX',
  SP500: '^GSPC',
}

export function parseDanjuanValuations(payload: DanjuanPayload): Record<string, IndexValuationItem> {
  const map: Record<string, IndexValuationItem> = {}
  for (const item of payload.data?.items ?? []) {
    const rawCode = (item.index_code ?? '').toUpperCase()
    const mapped = DANJUAN_CODE_MAP[rawCode]
    if (!mapped) continue
    const eva = item.eva_type === 'low' || item.eva_type === 'mid' || item.eva_type === 'high' ? item.eva_type : null
    map[mapped] = {
      code: rawCode,
      name: item.name ?? rawCode,
      pe: typeof item.pe === 'number' && Number.isFinite(item.pe) ? item.pe : null,
      pePercentile: typeof item.pe_percentile === 'number' && Number.isFinite(item.pe_percentile) ? item.pe_percentile : null,
      pb: typeof item.pb === 'number' && Number.isFinite(item.pb) ? item.pb : null,
      pbPercentile: typeof item.pb_percentile === 'number' && Number.isFinite(item.pb_percentile) ? item.pb_percentile : null,
      dividendYield: typeof item.yeild === 'number' && Number.isFinite(item.yeild) ? item.yeild : null,
      roe: typeof item.roe === 'number' && Number.isFinite(item.roe) ? item.roe : null,
      evaType: eva,
      updatedAt: typeof item.ts === 'number' && item.ts > 0 ? new Date(item.ts).toISOString() : null,
    }
  }
  return map
}

async function fetchDanjuanValuations(force = false): Promise<{
  map: Record<string, IndexValuationItem>
  source: 'DANJUAN' | 'UNAVAILABLE'
}> {
  if (!force && cacheState.valuations && Date.now() - cacheState.valuations.at < VALUATION_TTL_MS) {
    return cacheState.valuations.value
  }
  try {
    const payload = await fetchJsonWithCurlFallback<DanjuanPayload>(
      'https://danjuanapp.com/djapi/index_eva/dj',
      { 'User-Agent': BROWSER_UA, Accept: 'application/json' },
      7000,
    )
    const map = parseDanjuanValuations(payload)
    const value = { map, source: Object.keys(map).length > 0 ? ('DANJUAN' as const) : ('UNAVAILABLE' as const) }
    cacheState.valuations = { at: Date.now(), value }
    return value
  } catch {
    return cacheState.valuations?.value ?? { map: {}, source: 'UNAVAILABLE' }
  }
}

// ── 模拟环境数据（仅在 MARKET_PROVIDER=simulated / E2E 下使用） ───────────────

function buildSimulatedPoints(base: number, drift: number, days = 220): DailyClosePoint[] {
  const out: DailyClosePoint[] = []
  const now = Date.now()
  for (let i = days; i >= 0; i--) {
    const date = new Date(now - i * 86_400_000).toISOString().slice(0, 10)
    const wave = Math.sin(i / 14) * base * 0.06
    const close = Math.max(1, Math.round((base + drift * (days - i) / days + wave) * 100) / 100)
    out.push({ date, close })
  }
  return out
}

function buildSimulatedRaw(): GlobalMarketThermometerRaw {
  const nowIso = new Date().toISOString()
  const makeSnap = (symbol: string, label: string, latest: number, prev: number, base: number, drift: number): MarketDailySnapshot => {
    const points = buildSimulatedPoints(base, drift)
    points[points.length - 1] = { date: nowIso.slice(0, 10), close: latest }
    return {
      symbol,
      label,
      latest,
      prevClose: prev,
      changePct: prev > 0 ? latest / prev - 1 : 0,
      asOf: nowIso,
      points,
      source: 'SIMULATED',
    }
  }
  const cnnHist = buildSimulatedPoints(45, -18, 180).map((p) => ({
    date: p.date,
    score: Math.min(95, Math.max(8, Math.round(p.close))),
  }))
  return {
    fetchedAt: nowIso,
    simulated: true,
    gauges: {
      vxn: makeSnap('^VXN', '纳斯达克100恐慌指数 (VXN)', 36.4, 33.1, 22, 14),
      vix: makeSnap('^VIX', '标普500恐慌指数 (VIX)', 28.6, 26.2, 18, 10),
      gvz: makeSnap('^GVZ', '黄金波动率指数 (GVZ)', 19.2, 18.5, 16, 3),
      tnx: makeSnap('^TNX', '10年期美债收益率', 4.32, 4.28, 4.1, 0.2),
      dxy: makeSnap('DX-Y.NYB', '美元指数 (DXY)', 104.5, 104.1, 102, 2.5),
    },
    cnn: {
      score: 21,
      rating: 'extreme fear',
      previousClose: 26,
      previous1Week: 34,
      previous1Month: 52,
      previous1Year: 64,
      updatedAt: nowIso,
      history: cnnHist,
      indicators: [
        { key: 'market_momentum_sp500', label: '标普500动量（vs 125日均线）', score: 24, rating: 'extreme fear', latestValue: 5620 },
        { key: 'stock_price_strength', label: '股价强度（52周新高/新低）', score: 18, rating: 'extreme fear', latestValue: -4.2 },
        { key: 'stock_price_breadth', label: '市场广度（成交量广度）', score: 22, rating: 'extreme fear', latestValue: -320 },
        { key: 'put_call_options', label: '期权情绪（Put/Call 比率）', score: 19, rating: 'extreme fear', latestValue: 1.12 },
        { key: 'market_volatility_vix', label: '波动率情绪（VIX vs 50日均线）', score: 16, rating: 'extreme fear', latestValue: 28.6 },
        { key: 'safe_haven_demand', label: '避险需求（20日股债收益差）', score: 25, rating: 'fear', latestValue: -3.1 },
        { key: 'junk_bond_demand', label: '垃圾债利差（信用风险偏好）', score: 28, rating: 'fear', latestValue: 2.05 },
      ],
      source: 'CNN',
    },
    indices: {
      '^NDX': makeSnap('^NDX', '纳斯达克100', 18420, 18790, 20500, -2100),
      '^GSPC': makeSnap('^GSPC', '标普500', 5580, 5645, 5900, -320),
      '^SOX': makeSnap('^SOX', '费城半导体', 4420, 4560, 5200, -780),
      sh000300: makeSnap('sh000300', '沪深300', 3860, 3825, 3650, 210),
      sh000905: makeSnap('sh000905', '中证500', 5480, 5430, 5200, 280),
      sz399006: makeSnap('sz399006', '创业板指', 2110, 2145, 2050, 60),
      sh000688: makeSnap('sh000688', '科创50', 965, 952, 850, 115),
      sh000922: makeSnap('sh000922', '中证红利', 5320, 5290, 5100, 220),
      '^HSI': makeSnap('^HSI', '恒生指数', 19450, 19620, 18200, 1250),
      '^HSTECH': makeSnap('^HSTECH', '恒生科技', 4320, 4390, 3900, 420),
      AU9999: makeSnap('AU9999', '黄金 Au99.99', 642.5, 638.0, 545, 97.5),
    },
    valuations: {
      sh000300: { code: 'SH000300', name: '沪深300', pe: 12.4, pePercentile: 0.36, pb: 1.32, pbPercentile: 0.24, dividendYield: 0.031, roe: 0.106, evaType: 'low', updatedAt: nowIso },
      sh000905: { code: 'SH000905', name: '中证500', pe: 23.1, pePercentile: 0.31, pb: 1.72, pbPercentile: 0.19, dividendYield: 0.019, roe: 0.074, evaType: 'low', updatedAt: nowIso },
      sz399006: { code: 'SZ399006', name: '创业板指', pe: 31.8, pePercentile: 0.28, pb: 3.95, pbPercentile: 0.34, dividendYield: 0.011, roe: 0.124, evaType: 'low', updatedAt: nowIso },
      sh000688: { code: 'SH000688', name: '科创50', pe: 46.2, pePercentile: 0.58, pb: 4.1, pbPercentile: 0.48, dividendYield: 0.008, roe: 0.088, evaType: 'mid', updatedAt: nowIso },
      sh000922: { code: 'CSI000922', name: '中证红利', pe: 7.4, pePercentile: 0.42, pb: 0.78, pbPercentile: 0.35, dividendYield: 0.052, roe: 0.105, evaType: 'low', updatedAt: nowIso },
      '^HSI': { code: 'HSI', name: '恒生指数', pe: 9.2, pePercentile: 0.25, pb: 0.98, pbPercentile: 0.22, dividendYield: 0.041, roe: 0.106, evaType: 'low', updatedAt: nowIso },
    },
    valuationSource: 'DANJUAN',
  }
}

// ── 主入口：受控并发拉取全部情绪与宽基数据 ────────────────────────────────────

async function runWithConcurrency<T>(
  tasks: Array<() => Promise<T>>,
  concurrency: number,
  gapMs = 150,
): Promise<T[]> {
  const results = new Array<T>(tasks.length)
  let nextIdx = 0

  async function worker() {
    while (true) {
      const idx = nextIdx++
      if (idx >= tasks.length) return
      if (idx >= concurrency && gapMs > 0) {
        await sleep(gapMs)
      }
      results[idx] = await tasks[idx]()
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker()))
  return results
}

function preserveLastGoodSnapshot(snap: MarketDailySnapshot, key = snap.symbol): MarketDailySnapshot {
  const now = Date.now()
  if (!cacheState.lastGoodSnapshots) {
    cacheState.lastGoodSnapshots = {}
  }
  if (snap.latest != null) {
    cacheState.lastGoodSnapshots[key] = { at: now, value: snap }
    return snap
  }
  const prev = cacheState.lastGoodSnapshots[key]
  if (prev && now - prev.at < STALE_FALLBACK_TTL_MS) {
    return prev.value
  }
  return snap
}

function hasPartialFailure(raw: GlobalMarketThermometerRaw): boolean {
  const gaugeValues = Object.values(raw.gauges)
  const indexValues = Object.values(raw.indices)
  return (
    gaugeValues.some((g) => g.latest == null) ||
    indexValues.some((idx) => idx.latest == null) ||
    raw.cnn.score == null
  )
}

async function loadAllFresh(force: boolean): Promise<GlobalMarketThermometerRaw> {
  if (providerChain().every((p) => p === simulatedProvider)) {
    return buildSimulatedRaw()
  }

  // Yahoo Finance 对同 IP 瞬时高并发非常敏感，限制为 2 并发 + 150ms 间隔，避免触发 429
  // 10Y 美债与美元指数改走东财/新浪主源（Yahoo 兜底），既消除国内缺失也减轻 Yahoo 配额压力
  const yahooSpecs: Array<[string, string]> = [
    ['^VXN', '纳斯达克100恐慌指数 (VXN)'],
    ['^VIX', '标普500恐慌指数 (VIX)'],
    ['^GVZ', '黄金波动率指数 (GVZ)'],
    ['^NDX', '纳斯达克100'],
    ['^GSPC', '标普500'],
    ['^SOX', '费城半导体'],
    ['^HSI', '恒生指数'],
    ['^HSTECH', '恒生科技'],
  ]

  const [
    yahooResults,
    tnxRaw,
    dxyRaw,
    cnnRaw,
    hs300Raw, zz500Raw, cybRaw, kc50Raw, dividendRaw, goldRaw,
    valResult,
  ] = await Promise.all([
    runWithConcurrency(
      yahooSpecs.map(([sym, label]) => () => fetchYahooDaily(sym, label)),
      2,
      150,
    ),
    fetchUs10ySnapshot(),
    fetchDxySnapshot(),
    fetchCnnFearGreed(),
    fetchEastmoneyDaily('sh000300', '沪深300'),
    fetchEastmoneyDaily('sh000905', '中证500'),
    fetchEastmoneyDaily('sz399006', '创业板指'),
    fetchEastmoneyDaily('sh000688', '科创50'),
    fetchEastmoneyDaily('sh000922', '中证红利'),
    fetchEastmoneyDaily('AU9999', '黄金 Au99.99', 1150),
    fetchDanjuanValuations(force),
  ])

  const [vxnRaw, vixRaw, gvzRaw, ndxRaw, gspcRaw, soxRaw, hsiRaw, hstechPrimary] = yahooResults
  const hstechRaw = hstechPrimary.latest != null ? hstechPrimary : await fetchYahooDaily('3033.HK', '恒生科技')

  const vxn = preserveLastGoodSnapshot(vxnRaw)
  const vix = preserveLastGoodSnapshot(vixRaw)
  const gvz = preserveLastGoodSnapshot(gvzRaw)
  const tnx = preserveLastGoodSnapshot(tnxRaw)
  const dxy = preserveLastGoodSnapshot(dxyRaw)
  const ndx = preserveLastGoodSnapshot(ndxRaw)
  const gspc = preserveLastGoodSnapshot(gspcRaw)
  const sox = preserveLastGoodSnapshot(soxRaw)
  const hsi = preserveLastGoodSnapshot(hsiRaw)
  const hstech = preserveLastGoodSnapshot(hstechRaw, '^HSTECH')
  const hs300 = preserveLastGoodSnapshot(hs300Raw)
  const zz500 = preserveLastGoodSnapshot(zz500Raw)
  const cyb = preserveLastGoodSnapshot(cybRaw)
  const kc50 = preserveLastGoodSnapshot(kc50Raw)
  const dividend = preserveLastGoodSnapshot(dividendRaw)
  const gold = preserveLastGoodSnapshot(goldRaw)

  // 若 CNN 接口暂不可达，优先复用 24h 内上次成功值，其次利用 VIX + VXN + 标普500 动量构造透明降级情绪分
  let cnn = cnnRaw
  if (cnn.score != null && cnn.source === 'CNN') {
    cacheState.lastGoodCnn = { at: Date.now(), value: cnn }
  } else if (cacheState.lastGoodCnn && Date.now() - cacheState.lastGoodCnn.at < STALE_FALLBACK_TTL_MS) {
    cnn = cacheState.lastGoodCnn.value
  } else if (cnn.score == null && (vix.latest != null || vxn.latest != null)) {
    const vixTemp = vix.latest != null ? Math.max(0, Math.min(100, 100 - ((vix.latest - 12) / 28) * 100)) : null
    const vxnTemp = vxn.latest != null ? Math.max(0, Math.min(100, 100 - ((vxn.latest - 15) / 30) * 100)) : null
    let spMomentum: number | null = null
    if (gspc.latest != null && gspc.points.length >= 60) {
      const slice = gspc.points.slice(-125)
      const ma = slice.reduce((s, p) => s + p.close, 0) / slice.length
      if (ma > 0) {
        const dev = (gspc.latest - ma) / ma
        spMomentum = Math.max(0, Math.min(100, ((dev + 0.15) / 0.3) * 100))
      }
    }
    const parts = [vixTemp, vxnTemp, spMomentum].filter((v): v is number => v != null)
    if (parts.length > 0) {
      const score = Math.round((parts.reduce((s, v) => s + v, 0) / parts.length) * 10) / 10
      const rating =
        score < 25 ? 'extreme fear' : score < 45 ? 'fear' : score <= 55 ? 'neutral' : score <= 75 ? 'greed' : 'extreme greed'
      cnn = {
        ...cnnRaw,
        score,
        rating,
        updatedAt: new Date().toISOString(),
        source: 'SYNTHETIC_FALLBACK',
      }
    }
  }

  return {
    fetchedAt: new Date().toISOString(),
    simulated: false,
    gauges: { vxn, vix, gvz, tnx, dxy },
    cnn,
    indices: {
      '^NDX': ndx,
      '^GSPC': gspc,
      '^SOX': sox,
      sh000300: hs300,
      sh000905: zz500,
      sz399006: cyb,
      sh000688: kc50,
      sh000922: dividend,
      '^HSI': hsi,
      '^HSTECH': hstech,
      AU9999: gold,
    },
    valuations: valResult.map,
    valuationSource: valResult.source,
  }
}

export async function loadGlobalMarketThermometer(options?: { force?: boolean }): Promise<GlobalMarketThermometerRaw> {
  const force = options?.force === true
  if (!force && cacheState.snapshot) {
    const ttl = hasPartialFailure(cacheState.snapshot.value) ? PARTIAL_FAILURE_TTL_MS : SNAPSHOT_TTL_MS
    if (Date.now() - cacheState.snapshot.at < ttl) {
      return cacheState.snapshot.value
    }
  }
  if (!force && cacheState.pending) {
    return cacheState.pending
  }
  const req = loadAllFresh(force)
    .then((value) => {
      cacheState.snapshot = { at: Date.now(), value }
      return value
    })
    .finally(() => {
      cacheState.pending = undefined
    })
  cacheState.pending = req
  return req
}
