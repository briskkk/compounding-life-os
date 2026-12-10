'use client'

import { useEffect, useRef, useState } from 'react'
import { INDEX_MARKETS, type IndexMarket } from '@/lib/market/index-watchlist'
import type { QuoteData } from '@/lib/market/provider'
import { cx, fmtNum, toneOf } from '@/lib/format'

const POLL_MS = 60_000
const SCROLL_PIXELS_PER_SECOND = 36

interface MarketQuotes {
  quotes: Record<string, QuoteData>
  retained: string[]
}

const sourceLabels: Record<string, string> = {
  TENCENT: '腾讯',
  SINA: '新浪',
  EASTMONEY: '东方财富',
  YAHOO: 'Yahoo Finance',
}

function signedNumber(value: number) {
  const rounded = Number(value.toFixed(2))
  return `${rounded > 0 ? '+' : ''}${fmtNum(rounded)}`
}

function quoteTime(quote: QuoteData, timezone: string, historicalDate?: string) {
  if (historicalDate) return quote.tradingDate ?? null
  if (!quote.tradingDate || quote.asOf === quote.receivedAt) return null
  const localTime = new Intl.DateTimeFormat('zh-CN', {
    timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date(quote.asOf))
  return `${quote.tradingDate} ${localTime}`
}

function IndexRow({
  index,
  quote,
  retained,
  pending,
  market,
  historicalDate,
  portfolioDayPct,
  selected,
  onSelect,
}: {
  index: IndexMarket['indices'][number]
  quote?: QuoteData
  retained: boolean
  pending: boolean
  market: IndexMarket
  historicalDate?: string
  portfolioDayPct?: number | null
  selected: boolean
  onSelect?: (symbol: string) => void
}) {
  const closedOnTargetDay = Boolean(historicalDate && quote?.tradingDate && quote.tradingDate !== historicalDate)
  const delta = quote && quote.prevClose > 0 && !closedOnTargetDay ? quote.price - quote.prevClose : null
  const percent = delta != null && quote ? delta / quote.prevClose * 100 : null
  const indexPctDecimal = delta != null && quote ? delta / quote.prevClose : null
  const alphaPct = portfolioDayPct != null && indexPctDecimal != null ? (portfolioDayPct - indexPctDecimal) * 100 : null
  const time = quote ? quoteTime(quote, market.timezone, historicalDate) : null
  const quality = closedOnTargetDay
    ? '当日休市'
    : retained
      ? '沿用上次报价'
      : quote?.kind === 'SIMULATED'
        ? '模拟行情'
        : quote?.freshness === 'STALE'
          ? '报价滞后'
          : quote?.freshness === 'DELAYED'
            ? '延时'
            : null
  const source = quote && sourceLabels[quote.source]

  return (
    <li
      className={cx('market-index-row', onSelect && 'is-selectable', selected && 'is-selected')}
      data-index={index.symbol}
      aria-current={selected ? 'true' : undefined}
      onClick={onSelect ? () => onSelect(index.symbol) : undefined}
    >
      <div className="market-index-name">
        <div className="market-index-label">
          <strong>{index.label}</strong>
          <span>{market.label}</span>
          {selected && <em className="market-index-selected-badge">对比基准</em>}
        </div>
        <small>
          {time && quote && <time dateTime={quote.asOf}>{time}</time>}
          {source && <span title="行情来源">{source}</span>}
          {quality && <span className="market-index-quality">{quality}</span>}
          {!quote && <span>{pending ? '读取中' : '暂无报价'}</span>}
        </small>
      </div>
      <div className="market-index-values num">
        <strong title="指数点位">{quote ? fmtNum(quote.price) : '—'}</strong>
        <div className={`text-${toneOf(delta)}`}>
          <span title="较上一交易日收盘变动点数">{delta == null ? '—' : signedNumber(delta)}</span>
          <strong title="较上一交易日收盘涨跌幅">{percent == null ? '—' : `${signedNumber(percent)}%`}</strong>
        </div>
        {alphaPct != null && (
          <span
            className={cx('market-index-alpha', alphaPct >= 0 ? 'text-up' : 'text-down')}
            title="组合当日收益率减该指数涨跌幅"
          >
            {alphaPct >= 0 ? '跑赢' : '跑输'} {signedNumber(alphaPct)}%
          </span>
        )}
      </div>
    </li>
  )
}

export function MarketIndexBoard({
  date,
  portfolioDayPct,
  selectedSymbol,
  onSelectSymbol,
  onQuotesChange,
}: {
  /** 历史交易日 YYYY-MM-DD；不传表示当日实时行情 */
  date?: string
  /** 组合当日/所选日收益率（小数形式，如 0.012 = +1.20%），用于计算超额收益 */
  portfolioDayPct?: number | null
  selectedSymbol?: string | null
  onSelectSymbol?: (symbol: string) => void
  onQuotesChange?: (quotes: Record<string, QuoteData>) => void
} = {}) {
  const historical = Boolean(date)
  const viewportRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const [paused, setPaused] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [reducedMotion, setReducedMotion] = useState(false)
  const [quotesByMarket, setQuotesByMarket] = useState<Partial<Record<IndexMarket['key'], MarketQuotes>>>({})

  useEffect(() => {
    setQuotesByMarket({})
  }, [date])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const controller = new AbortController()

    async function refresh() {
      if (historical || document.visibilityState === 'visible') {
        await Promise.all(INDEX_MARKETS.map(async (market) => {
          let received: QuoteData[] = []
          try {
            const qs = new URLSearchParams({ market: market.key })
            if (date) qs.set('date', date)
            const response = await fetch(`/api/market-indices?${qs}`, { signal: controller.signal })
            if (response.ok) {
              const result = await response.json() as { quotes?: QuoteData[] }
              if (Array.isArray(result.quotes)) received = result.quotes
            }
          } catch {
            // A partial update retains the last observed value with its original time.
          }
          if (controller.signal.aborted) return
          const fresh = Object.fromEntries(received.map((quote) => [quote.symbol, quote]))
          setQuotesByMarket((previous) => {
            const cached = historical ? {} : (previous[market.key]?.quotes ?? {})
            return {
              ...previous,
              [market.key]: {
                quotes: { ...cached, ...fresh },
                retained: Object.keys(cached).filter((symbol) => !fresh[symbol]),
              },
            }
          })
        }))
      }
      if (!historical && !controller.signal.aborted) timer = setTimeout(refresh, POLL_MS)
    }

    void refresh()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [date, historical])

  useEffect(() => {
    if (!onQuotesChange) return
    const merged: Record<string, QuoteData> = {}
    for (const market of INDEX_MARKETS) {
      const q = quotesByMarket[market.key]?.quotes
      if (q) Object.assign(merged, q)
    }
    onQuotesChange(merged)
  }, [quotesByMarket, onQuotesChange])

  useEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)')
    const syncPreference = () => setReducedMotion(preference.matches)
    syncPreference()
    preference.addEventListener('change', syncPreference)
    return () => preference.removeEventListener('change', syncPreference)
  }, [])

  const playing = !historical && !paused && !hovered && !focused && !reducedMotion

  useEffect(() => {
    const viewport = viewportRef.current
    const list = listRef.current
    if (!playing || !viewport || !list) return

    let cycleWidth = list.getBoundingClientRect().width
    let offset = viewport.scrollLeft
    let previousTime: number | undefined
    const sizeObserver = new ResizeObserver(() => { cycleWidth = list.getBoundingClientRect().width })
    sizeObserver.observe(list)

    const advance = (time: number) => {
      if (previousTime != null && cycleWidth > 0) {
        offset = (offset + Math.min(time - previousTime, 50) * SCROLL_PIXELS_PER_SECOND / 1000) % cycleWidth
        viewport.scrollLeft = offset
      }
      previousTime = time
      frame = requestAnimationFrame(advance)
    }

    let frame = requestAnimationFrame(advance)
    return () => {
      cancelAnimationFrame(frame)
      sizeObserver.disconnect()
    }
  }, [playing])

  const rows = INDEX_MARKETS.flatMap((market) => {
    const data = quotesByMarket[market.key]
    return market.indices.map((index) => (
      <IndexRow
        key={index.symbol}
        index={index}
        quote={data?.quotes[index.symbol]}
        pending={!data}
        retained={data?.retained.includes(index.symbol) ?? false}
        market={market}
        historicalDate={date}
        portfolioDayPct={portfolioDayPct}
        selected={selectedSymbol === index.symbol}
        onSelect={onSelectSymbol}
      />
    ))
  })

  return (
    <section className={cx('market-index-board', historical && 'is-historical')} aria-labelledby="market-index-heading">
      <header className="market-index-header">
        <h2 id="market-index-heading">主要指数</h2>
        <span>
          {historical
            ? `${date} 当日收盘涨跌 · 点击任意指数设为对比基准`
            : '点位及较昨收涨跌 · 点击指数可对比组合超额'}
        </span>
        {!historical && (
          <button className="market-index-play" type="button" onClick={() => setPaused((current) => !current)}>
            {paused ? '继续滚动' : '暂停滚动'}
          </button>
        )}
      </header>
      <div
        className="market-index-viewport"
        ref={viewportRef}
        role="region"
        aria-label="中美指数行情"
        tabIndex={0}
        onPointerEnter={(event) => { if (event.pointerType === 'mouse') setHovered(true) }}
        onPointerLeave={(event) => { if (event.pointerType === 'mouse') setHovered(false) }}
        onPointerDown={(event) => { if (!historical && event.pointerType !== 'mouse') setPaused(true) }}
        onFocus={(event) => setFocused(event.currentTarget.matches(':focus-visible'))}
        onBlur={() => setFocused(false)}
      >
        {historical ? (
          <ul className="market-index-grid">{rows}</ul>
        ) : (
          <div className="market-index-track">
            <ul className="market-index-list" ref={listRef}>{rows}</ul>
            <ul className="market-index-list market-index-repeat" aria-hidden="true">{rows}</ul>
          </div>
        )}
      </div>
    </section>
  )
}
