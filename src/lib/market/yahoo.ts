// Yahoo Finance v8 chart API：US / HK 分钟级盘中数据（免费，需 UA 头）
// 注意：Yahoo 对 Node fetch 的 TLS 指纹有拦截，传输失败时回落 curl 子进程
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { parseSymbol } from './symbols'
import { dateKeyAt } from '@/lib/engine/watch-market'
import type { QuoteData } from './provider'

const execFileAsync = promisify(execFile)

export interface IntradayPoint {
  t: number // epoch ms
  price: number
}

export interface IntradaySeries {
  symbol: string
  currency: string
  points: IntradayPoint[]
  prevClose: number | null
  source: string
}

export function toYahooSymbol(symbol: string): string | null {
  const p = parseSymbol(symbol)
  if (p.market === 'US') return p.code.split('.')[0]
  if (p.market === 'HK') return `${p.code.slice(-4)}.HK` // 00700 → 0700.HK
  if (p.market === 'CN_A') return `${p.code}${p.code.startsWith('6') || p.code.startsWith('5') ? '.SS' : '.SZ'}`
  return null
}

const UA = { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36' }

interface YahooChartResponse {
  chart?: {
    result?: {
      meta?: {
        currency?: string
        symbol?: string
        instrumentType?: string
        regularMarketPrice?: number
        regularMarketTime?: number
        chartPreviousClose?: number
        previousClose?: number
      }
      timestamp?: number[]
      indicators?: { quote?: { close?: (number | null)[] }[] }
    }[]
    error?: unknown
  }
}

/** 解析 v8 chart 报文（纯函数，可测试） */
export function parseYahooChart(json: YahooChartResponse): { points: IntradayPoint[]; prevClose: number | null; currency: string } {
  const result = json.chart?.result?.[0]
  const timestamps = result?.timestamp ?? []
  const closes = result?.indicators?.quote?.[0]?.close ?? []
  const points: IntradayPoint[] = []
  for (let i = 0; i < Math.min(timestamps.length, closes.length); i++) {
    const c = closes[i]
    if (c != null && Number.isFinite(c)) points.push({ t: timestamps[i] * 1000, price: c })
  }
  const meta = result?.meta ?? {}
  return {
    points,
    prevClose: meta.chartPreviousClose ?? meta.previousClose ?? null,
    currency: meta.currency ?? 'USD',
  }
}

async function fetchYahooJson(url: string): Promise<YahooChartResponse> {
  try {
    const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(8000), cache: 'no-store' })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return (await res.json()) as YahooChartResponse
  } catch {
    // 回落 curl 传输（容器镜像需含 curl，见 Dockerfile）
    const { stdout } = await execFileAsync(
      'curl',
      ['-sS', '--max-time', '10', '-H', `User-Agent: ${UA['User-Agent']}`, url],
      { maxBuffer: 8 * 1024 * 1024 },
    )
    return JSON.parse(stdout) as YahooChartResponse
  }
}

export async function yahooIntraday(symbol: string, range: '1d' | '5d' = '1d'): Promise<IntradaySeries> {
  const code = toYahooSymbol(symbol)
  if (!code) throw new Error(`Yahoo 不支持：${symbol}`)
  const json = await fetchYahooJson(`https://query1.finance.yahoo.com/v8/finance/chart/${code}?interval=1m&range=${range}`)
  const { points, prevClose, currency } = parseYahooChart(json)
  if (points.length === 0) throw new Error(`Yahoo 无盘中数据：${symbol}`)
  return { symbol, currency, points, prevClose, source: 'YAHOO' }
}

/** 全球指数分钟级分时（如 ^GSPC / ^NDX / ^SOX），供看盘分时叠加对比 */
export async function yahooIndexIntraday(symbol: string): Promise<IntradaySeries> {
  const json = await fetchYahooJson(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1m&range=1d`)
  const { points, prevClose, currency } = parseYahooChart(json)
  if (points.length === 0) throw new Error(`Yahoo 无指数盘中数据：${symbol}`)
  return { symbol, currency, points, prevClose, source: 'YAHOO' }
}


// 单场次响应中的 chartPreviousClose 才是报价交易日的昨收，多日响应会返回区间基准。
export function parseYahooIndexQuote(json: YahooChartResponse, symbol: string, timezone: string): QuoteData | null {
  const meta = json.chart?.result?.[0]?.meta
  if (meta?.symbol !== symbol || meta.instrumentType !== 'INDEX') return null
  const { regularMarketPrice: price, regularMarketTime: time } = meta
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0 || typeof time !== 'number' || time <= 0) return null
  const observedAt = new Date(time * 1000)
  if (!Number.isFinite(observedAt.getTime())) return null
  const prevClose = [meta.previousClose, meta.chartPreviousClose].find((close) => close != null && Number.isFinite(close) && close > 0) ?? 0
  return {
    symbol, price, prevClose,
    changePct: prevClose > 0 ? price / prevClose - 1 : 0,
    asOf: observedAt.toISOString(),
    tradingDate: dateKeyAt(observedAt, timezone),
    source: 'YAHOO',
    kind: 'MARKET',
    freshness: 'UNKNOWN',
  }
}

export async function yahooIndexQuote(symbol: string, timezone: string): Promise<QuoteData> {
  const json = await fetchYahooJson(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=5m&range=1d`)
  const quote = parseYahooIndexQuote(json, symbol, timezone)
  if (!quote) throw new Error(`Yahoo 无有效指数报价：${symbol}`)
  return quote
}

/** 从 Yahoo 日线响应中提取指定交易日（或之前最近交易日）的收盘价与前收，用于历史看盘大盘对比 */
export function parseYahooIndexHistoryOnDate(
  json: YahooChartResponse,
  symbol: string,
  targetDate: string,
  timezone: string,
): QuoteData | null {
  const result = json.chart?.result?.[0]
  const timestamps = result?.timestamp ?? []
  const closes = result?.indicators?.quote?.[0]?.close ?? []
  const byDate = new Map<string, { ts: number; close: number }>()
  for (let i = 0; i < Math.min(timestamps.length, closes.length); i++) {
    const close = closes[i]
    const ts = timestamps[i]
    if (close == null || !Number.isFinite(close) || close <= 0 || !Number.isFinite(ts)) continue
    const day = dateKeyAt(new Date(ts * 1000), timezone)
    byDate.set(day, { ts, close })
  }
  const days = [...byDate.keys()].sort()
  const idx = days.findLastIndex((day) => day <= targetDate)
  if (idx < 0) return null
  const tradingDate = days[idx]
  const current = byDate.get(tradingDate)!
  const prevClose = idx > 0 ? byDate.get(days[idx - 1])!.close : 0
  return {
    symbol,
    price: current.close,
    prevClose,
    changePct: prevClose > 0 ? current.close / prevClose - 1 : 0,
    asOf: new Date(current.ts * 1000).toISOString(),
    tradingDate,
    source: 'YAHOO',
    kind: 'MARKET',
    freshness: 'UNKNOWN',
  }
}

export async function yahooIndexQuoteOnDate(symbol: string, targetDate: string, timezone: string): Promise<QuoteData> {
  const targetMs = new Date(`${targetDate}T12:00:00Z`).getTime()
  const period1 = Math.floor((targetMs - 14 * 86_400_000) / 1000)
  const period2 = Math.floor((targetMs + 2 * 86_400_000) / 1000)
  const json = await fetchYahooJson(
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&period1=${period1}&period2=${period2}`,
  )
  const quote = parseYahooIndexHistoryOnDate(json, symbol, targetDate, timezone)
  if (!quote) throw new Error(`Yahoo 无历史指数报价：${symbol} @ ${targetDate}`)
  return quote
}
