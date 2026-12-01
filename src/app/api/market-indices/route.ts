import type { NextRequest } from 'next/server'
import { getSession } from '@/lib/session'
import { providerChain, quoteSmart, simulatedProvider } from '@/lib/market'
import { cachedQuote } from '@/lib/market/cache'
import { INDEX_MARKETS } from '@/lib/market/index-watchlist'
import { yahooIndexQuote } from '@/lib/market/yahoo'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }

export async function GET(request: NextRequest) {
  if (!await getSession()) return Response.json({ error: '请先登录' }, { status: 401, headers })
  const market = INDEX_MARKETS.find(({ key }) => key === request.nextUrl.searchParams.get('market'))
  if (!market) return Response.json({ error: '未知指数市场' }, { status: 400, headers })

  const simulated = providerChain().every((provider) => provider === simulatedProvider)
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
