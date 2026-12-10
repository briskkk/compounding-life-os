import type { NextRequest } from 'next/server'
import { getSession } from '@/lib/session'
import { historySmart, providerChain, quoteSmart, simulatedProvider } from '@/lib/market'
import { PROVIDER_LABEL } from '@/lib/market/simulated'
import { cachedQuote } from '@/lib/market/cache'
import { INDEX_MARKETS } from '@/lib/market/index-watchlist'
import { yahooIndexQuote, yahooIndexQuoteOnDate } from '@/lib/market/yahoo'
import { dateKeyAt } from '@/lib/engine/watch-market'
import type { QuoteData } from '@/lib/market/provider'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function quoteFromBars(
  symbol: string,
  bars: { date: Date; close: number }[],
  targetDate: string,
  source: string,
  kind: QuoteData['kind'],
  timezone: string,
): QuoteData | null {
  const byDate = new Map<string, { date: Date; close: number }>()
  for (const bar of bars) {
    if (!Number.isFinite(bar.close) || bar.close <= 0) continue
    const day = dateKeyAt(bar.date, timezone)
    byDate.set(day, { date: bar.date, close: bar.close })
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
    asOf: current.date.toISOString(),
    tradingDate,
    source,
    kind,
    freshness: 'UNKNOWN',
  }
}

export async function GET(request: NextRequest) {
  if (!await getSession()) return Response.json({ error: '请先登录' }, { status: 401, headers })
  const market = INDEX_MARKETS.find(({ key }) => key === request.nextUrl.searchParams.get('market'))
  if (!market) return Response.json({ error: '未知指数市场' }, { status: 400, headers })

  const rawDate = request.nextUrl.searchParams.get('date')
  const todayKey = dateKeyAt(new Date())
  const historicalDate = rawDate && DATE_RE.test(rawDate) && rawDate < todayKey ? rawDate : null

  const simulated = providerChain().every((provider) => provider === simulatedProvider)

  if (historicalDate) {
    const targetMs = new Date(`${historicalDate}T12:00:00+08:00`).getTime()
    const from = new Date(targetMs - 14 * 86_400_000)
    const to = new Date(targetMs + 2 * 86_400_000)
    const quotes = await Promise.allSettled(market.indices.map(async ({ symbol }) => {
      if (simulated) {
        return cachedQuote(`index-hist-sim|${symbol}|${historicalDate}`, async () => {
          const bars = await simulatedProvider.history(symbol, from, to)
          const q = quoteFromBars(symbol, bars, historicalDate, PROVIDER_LABEL, 'SIMULATED', market.timezone)
          if (!q) throw new Error(`无历史模拟数据：${symbol}`)
          return q
        })
      }
      if (market.key === 'cn') {
        return cachedQuote(`index-hist-cn|${symbol}|${historicalDate}`, async () => {
          const hist = await historySmart(symbol, from, to, { route: 'EXCHANGE' })
          const q = quoteFromBars(
            symbol,
            hist.bars,
            historicalDate,
            hist.source,
            hist.source === PROVIDER_LABEL ? 'SIMULATED' : 'MARKET',
            market.timezone,
          )
          if (!q) throw new Error(`无历史指数数据：${symbol}`)
          return q
        })
      }
      return cachedQuote(`index-hist-yahoo|${symbol}|${historicalDate}`, () => yahooIndexQuoteOnDate(symbol, historicalDate, market.timezone))
    }))

    return Response.json({
      date: historicalDate,
      quotes: quotes.flatMap((result) =>
        result.status === 'fulfilled' && (simulated || result.value.kind !== 'SIMULATED') ? [result.value] : [],
      ),
    }, { headers })
  }

  const quotes = await Promise.allSettled(market.indices.map(({ symbol }) => {
    if (simulated) return cachedQuote(`index-simulated|${symbol}`, () => simulatedProvider.quote(symbol))
    if (market.key === 'cn') return quoteSmart(symbol, { route: 'EXCHANGE' })
    return cachedQuote(`index-yahoo|${symbol}`, () => yahooIndexQuote(symbol, market.timezone))
  }))

  return Response.json({
    quotes: quotes.flatMap((result) =>
      result.status === 'fulfilled' && (simulated || result.value.kind !== 'SIMULATED') ? [result.value] : [],
    ),
  }, { headers })
}
