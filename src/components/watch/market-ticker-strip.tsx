'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useState } from 'react'
import type { QuoteData } from '@/lib/market/provider'
import { cx, fmtNum, toneOf } from '@/lib/format'

interface TickerQuote {
  symbol: string
  label: string
  quote?: QuoteData
}

const CORE_TICKERS: Array<{ symbol: string; label: string; market: 'cn' | 'us' }> = [
  { symbol: 'sh000300', label: '沪深300', market: 'cn' },
  { symbol: 'sz399006', label: '创业板指', market: 'cn' },
  { symbol: '^GSPC', label: '标普500', market: 'us' },
  { symbol: '^NDX', label: '纳斯达克100', market: 'us' },
]

export function MarketTickerStrip() {
  const pathname = usePathname()
  const [quotes, setQuotes] = useState<Record<string, QuoteData>>({})
  const hiddenOnWatch = pathname === '/watch'

  useEffect(() => {
    if (hiddenOnWatch) return
    const controller = new AbortController()
    let active = true

    async function load() {
      await Promise.all(
        (['cn', 'us'] as const).map(async (market) => {
          try {
            const res = await fetch(`/api/market-indices?market=${market}`, { signal: controller.signal })
            if (!res.ok) return
            const data = (await res.json()) as { quotes?: QuoteData[] }
            if (active && Array.isArray(data.quotes)) {
              const mapped = Object.fromEntries(data.quotes.map((q) => [q.symbol, q]))
              setQuotes((prev) => ({ ...prev, ...mapped }))
            }
          } catch {
            // 静默忽略中止或离线错误，保持终端条不崩溃
          }
        }),
      )
    }

    void load()
    const timer = setInterval(() => void load(), 60_000)
    return () => {
      active = false
      controller.abort()
      clearInterval(timer)
    }
  }, [hiddenOnWatch])

  if (hiddenOnWatch) return null

  const items: TickerQuote[] = CORE_TICKERS.map((t) => ({
    symbol: t.symbol,
    label: t.label,
    quote: quotes[t.symbol],
  }))

  return (
    <div className="instrument-ticker-strip" role="region" aria-label="实时市场指数条">
      <div className="instrument-ticker-track">
        <span className="instrument-ticker-badge">指数</span>
        {items.map((item) => {
          const q = item.quote
          const pct = q && q.prevClose > 0 ? ((q.price - q.prevClose) / q.prevClose) * 100 : null
          const tone = pct == null ? 'flat' : toneOf(pct)
          const pctText = pct == null ? '—' : `${pct > 0 ? '+' : ''}${pct.toFixed(2)}%`
          return (
            <div key={item.symbol} className="instrument-ticker-item">
              <span className="instrument-ticker-name">{item.label}</span>
              <span className="num instrument-ticker-price">
                {q ? fmtNum(q.price) : '—'}
              </span>
              <span
                className={cx(
                  'num instrument-ticker-pct',
                  tone === 'up' ? 'text-up' : tone === 'down' ? 'text-down' : 'text-ink-faint',
                )}
              >
                {pctText}
              </span>
            </div>
          )
        })}
      </div>
      <Link href="/watch" className="instrument-ticker-link">看盘终端 →</Link>
    </div>
  )
}
