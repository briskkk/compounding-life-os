'use client'

// 看盘客户端：30s 轮询分时数据与报价，合成当日组合收益曲线 + 实时估值表
import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { buildIntradayCurves, type CurveHolding } from '@/lib/engine/intraday'
import type { PerformanceCurvePoint } from '@/lib/engine/period-performance'
import {
  HOLDING_SORT_HEADERS,
  holdingAriaSort,
  sortHoldings,
  toggleHoldingSort,
  type HoldingSort,
  type HoldingSortKey,
} from '@/lib/engine/holding-sort'
import { dateKeyAt, seriesTradingDate } from '@/lib/engine/watch-market'
import type { IntradaySeries } from '@/lib/market/intraday'
import { Panel, ScopeLabel } from '@/components/ui/ui'
import { IntradayChart } from '@/components/ui/charts'
import { cx, fmtCNY, fmtDateTime, fmtMoney, fmtPct, fmtQty } from '@/lib/format'
import { MarketSourceTag, PositionSourceTag } from '@/components/ui/valuation-source'
import { HoldingFilterBar, type HoldingFilterValue } from './holding-filter-bar'
import { parseWatchSort } from '@/lib/engine/watch-filter'
import { TableScroll } from '@/components/ui/table-scroll'
import { SortHeader } from '@/components/ui/sort-header'
import { MarketIndexBoard } from './market-index-board'
import { WatchDomainNav } from '@/components/layout/watch-domain-nav'
import { INDEX_MARKETS } from '@/lib/market/index-watchlist'
import type { QuoteData } from '@/lib/market/provider'
import { StrategyGroups } from './strategy-groups'
import type { GroupDayReturn } from '@/lib/engine/strategy-groups'
import { hasWatchDayPnl, summarizeWatchGroups, watchHoldingValue, type StaticRow, type WatchHolding } from '@/lib/engine/watch-holdings'
import { strategyName } from '@/lib/engine/strategy-allocation'
import type { QuoteKind } from '@/lib/market/provider'
import { valuationStatusText } from '@/components/ui/valuation-status-text'
import { isSgeGoldSymbol } from '@/lib/market/gold'
import { sgeSessionDate } from '@/lib/engine/sge-session'
import { WatchDateNavigation, type WatchDates } from './watch-date-navigation'

interface QuoteLite {
  symbol: string
  price: number
  prevClose: number
  source: string
  asOf: string
  tradingDate?: string
  rawPrice?: number
  rawPrevClose?: number
  kind?: QuoteKind
  confidencePct?: number
}

import type { WatchQdiiBadge } from '@/lib/market/qdii-premium-data'

const POLL_MS = 30_000
const COLLAPSED_ROW_COUNT = 8
const INTRADAY_TIME_FORMATTER = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit' })

export function WatchClient({
  holdings,
  report,
  loadedDay,
  dates,
  staticValueCny,
  staticInvestableValueCny,
  staticRows,
  groupReturns,
  qdiiBadges,
  initialSort,
  initialQuery,
  initialPortfolio,
  initialOnlyExcluded,
}: {
  holdings: WatchHolding[]
  report: PerformanceCurvePoint | null
  loadedDay: string
  dates: WatchDates
  staticValueCny: number
  staticInvestableValueCny: number
  staticRows: StaticRow[]
  groupReturns: GroupDayReturn[]
  qdiiBadges?: Record<string, WatchQdiiBadge>
  initialSort: HoldingSort
  initialQuery: string
  initialPortfolio: string | null
  initialOnlyExcluded: boolean
}) {
  const [seriesMap, setSeriesMap] = useState<Map<string, IntradaySeries>>(new Map())
  const [quotes, setQuotes] = useState<Map<string, QuoteLite>>(new Map())
  const [asOf, setAsOf] = useState<string | null>(null)
  const [sort, setSort] = useState<HoldingSort>(initialSort)
  const [query, setQuery] = useState(initialQuery)
  const [portfolio, setPortfolio] = useState<string | null>(initialPortfolio)
  const [onlyExcluded, setOnlyExcluded] = useState(initialOnlyExcluded)
  const [showAllRows, setShowAllRows] = useState(false)
  const [benchmarkSymbol, setBenchmarkSymbol] = useState<string>('sh000300')
  const [indexQuotes, setIndexQuotes] = useState<Record<string, QuoteData>>({})
  const [showBenchmarkCurve, setShowBenchmarkCurve] = useState(true)
  const [benchmarkSeriesMap, setBenchmarkSeriesMap] = useState<Record<string, IntradaySeries>>({})
  const pathname = usePathname()
  const router = useRouter()
  const searchParams = useSearchParams()
  // 最近一次由本页写进 URL 的状态：用来区分「浏览器前进/后退」与「服务端重新渲染」，
  // 避免回退时覆盖用户当前输入，也避免无谓地把 URL 再写一遍。
  const navSyncRef = useRef(`${initialSort}|${initialQuery}|${initialPortfolio ?? ''}|${initialOnlyExcluded}`)
  // 最近一次「本页写过 / 已应用到视图」的查询串：用来把 URL 变化与本地输入区分开
  const appliedUrlRef = useRef(`?${searchParams.toString()}`)
  const now = new Date()
  const todayKey = dateKeyAt(now)
  const historical = dates.selected != null
  const reportDay = dates.selected ?? report?.date
  const lastReportRefresh = useRef({ quoteKey: '', time: Date.now() })

  useEffect(() => {
    if (!historical && todayKey !== loadedDay) router.refresh()
  }, [historical, todayKey, loadedDay, router])
  const localMarketSymbols = [...new Set(holdings
    .filter((holding) => holding.cls !== 'FUND' && holding.currency === 'CNY')
    .map((holding) => holding.quoteSymbol))].join(',')
  const overseasSymbols = [...new Set(holdings
    .filter((holding) => holding.cls !== 'FUND' && holding.currency !== 'CNY')
    .map((holding) => holding.quoteSymbol))].join(',')
  const fundSymbols = [...new Set(holdings.filter((holding) => holding.cls === 'FUND').map((holding) => holding.quoteSymbol))].join(',')
  const symbols = [localMarketSymbols, overseasSymbols, fundSymbols].filter(Boolean).join(',')

  useEffect(() => {
    if (historical || symbols.length === 0) return
    let alive = true
    let inFlight = false
    const controller = new AbortController()
    const load = async () => {
      if (inFlight || document.visibilityState !== 'visible') return
      inFlight = true
      const primaryMarketSymbols = localMarketSymbols.length > 0 ? localMarketSymbols : overseasSymbols
      const secondaryMarketSymbols = localMarketSymbols.length > 0 ? overseasSymbols : ''
      const fetchSeries = (requestedSymbols: string) => fetch(`/api/intraday?symbols=${requestedSymbols}`, {
        cache: 'no-store',
        signal: controller.signal,
      })
        .then((response) => response.json() as Promise<{ asOf: string; series: Record<string, IntradaySeries> }>)
      const mergeSeries = (data: { asOf: string; series: Record<string, IntradaySeries> }) => {
        if (!alive) return
        setSeriesMap((previous) => new Map([...previous, ...Object.entries(data.series)]))
        setAsOf(data.asOf)
      }
      const pricesRequest = fetch(`/api/prices?symbols=${symbols}`, {
        cache: 'no-store',
        signal: controller.signal,
      })
        .then((response) => response.json() as Promise<{ quotes: QuoteLite[] }>)
      const marketRequest = primaryMarketSymbols.length > 0
        ? fetchSeries(primaryMarketSymbols)
        : Promise.resolve(null)

      try {
        const [pricesResult, marketResult] = await Promise.allSettled([pricesRequest, marketRequest])
        if (!alive) return
        if (pricesResult.status === 'fulfilled') {
          const latest = pricesResult.value.quotes
          setQuotes(new Map(latest.map((quote) => [quote.symbol, quote])))
          const quoteKey = latest.map((quote) => `${quote.symbol}:${quote.tradingDate}:${quote.price}:${quote.kind}`).sort().join('|')
          const time = Date.now()
          if (lastReportRefresh.current.quoteKey !== quoteKey || time - lastReportRefresh.current.time >= 120_000) {
            lastReportRefresh.current = { quoteKey, time }
            router.refresh()
          }
          setAsOf(pricesResult.value.quotes[0]?.asOf ?? null)
        }
        if (marketResult.status === 'fulfilled' && marketResult.value) {
          mergeSeries(marketResult.value)
        }

        // 海外行情与基金估值放到第二阶段并行补全，任一慢源都不再阻塞首条境内收益曲线。
        await Promise.allSettled([
          secondaryMarketSymbols.length > 0 ? fetchSeries(secondaryMarketSymbols).then(mergeSeries) : Promise.resolve(),
          fundSymbols.length > 0 ? fetchSeries(fundSymbols).then(mergeSeries) : Promise.resolve(),
        ])
      } finally {
        inFlight = false
      }
    }
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') void load()
    }
    void load()
    const t = setInterval(load, POLL_MS)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      alive = false
      controller.abort()
      clearInterval(t)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [fundSymbols, historical, localMarketSymbols, overseasSymbols, router, symbols])

  /**
   * 把「显式给出」的排序/筛选写进 URL。
   *
   * 两条纪律（都来自踩过的坑）：
   * 1. 必须走 router.replace，不能用 window.history.replaceState——Next 的 useSearchParams
   *    不跟着裸 history 变化，下一次更新就会基于旧的查询串重建 URL。
   * 2. 只能基于**当前渲染的状态**构造（调用点把 state 一起传进来），不能用 useSearchParams /
   *    自己缓存的查询串：连续点击时它们可能还停在上一轮，导致「切到市值再点一次」算错方向。
   * 只同步视图状态，watch 页本身是 force-dynamic，重新渲染服务端组件代价可控。
   */
  function writeUrl(next: HoldingFilterValue, nextSort: HoldingSort) {
    const syncKey = `${nextSort}|${next.query}|${next.portfolio ?? ''}|${next.onlyExcluded}`
    if (syncKey === navSyncRef.current) return
    // 记成本页刚写过的一份：URL 变化触发的 effect 看到一致就不会再覆盖用户输入
    navSyncRef.current = syncKey
    const params = new URLSearchParams()
    if (dates.selected) params.set('date', dates.selected)
    const group = searchParams.get('group')
    if (group) params.set('group', group)
    if (nextSort !== 'value-desc') params.set('sort', nextSort)
    const trimmed = next.query.trim()
    if (trimmed) params.set('q', trimmed)
    if (next.portfolio) params.set('portfolio', next.portfolio)
    if (next.onlyExcluded) params.set('excl', '1')
    const search = params.toString()
    appliedUrlRef.current = search ? `?${search}` : ''
    router.replace(search ? `${pathname}?${search}` : pathname, { scroll: false })
  }

  // URL → 视图状态：浏览器前进/后退，以及服务端按 URL 重新渲染后回填。
  // 本页刚写过的那一份（appliedUrlRef）跳过，避免覆盖用户正在输入的内容。
  useEffect(() => {
    const search = searchParams.toString()
    const nextQueryString = search ? `?${search}` : ''
    if (nextQueryString === appliedUrlRef.current) return
    appliedUrlRef.current = nextQueryString
    const nextSort = parseWatchSort(searchParams.get('sort') ?? undefined)
    const nextQuery = searchParams.get('q') ?? ''
    const nextPortfolio = searchParams.get('portfolio')
    const nextExcluded = searchParams.get('excl') === '1'
    navSyncRef.current = `${nextSort}|${nextQuery}|${nextPortfolio ?? ''}|${nextExcluded}`
    setSort(nextSort)
    setQuery(nextQuery)
    setPortfolio(nextPortfolio)
    setOnlyExcluded(nextExcluded)
  }, [searchParams])

  // Live valuation can update independently of the reporting session. Historical rows are fixed to that session.
  const rows = useMemo(() => holdings.map((holding) => {
    const series = historical ? undefined : seriesMap.get(holding.quoteSymbol)
    const quote = historical ? undefined : quotes.get(holding.quoteSymbol)
    const isNextSessionGold = !historical && isSgeGoldSymbol(holding.quoteSymbol)
      && quote?.tradingDate != null && reportDay != null && quote.tradingDate > reportDay
    const price = isNextSessionGold ? (holding.reportPrice ?? holding.price) : (quote?.rawPrice ?? holding.price)
    const prevClose = isNextSessionGold ? (holding.reportPrevious ?? holding.prevClose) : (quote?.rawPrevClose ?? holding.prevClose)
    const tradingDate = isNextSessionGold ? (reportDay ?? holding.tradingDate) : (quote?.tradingDate ?? holding.tradingDate)
    const valueCny = watchHoldingValue(holding, price)
    const included = hasWatchDayPnl(holding, historical)
    const previousValue = holding.reportPnlBasis
    let pnlNote: string | null = null
    if (historical && holding.reportQuoteStatus === 'market-closed') pnlNote = price == null ? '休市 · 无报价' : '休市沿用前收'
    else if (!historical && holding.reportQuoteStatus === 'suspended') pnlNote = '未开盘/停牌'
    else if (!included) pnlNote = price == null ? '无报价' : '未计入'
    else if (previousValue == null) pnlNote = '缺昨收'
    else if (isNextSessionGold) pnlNote = '夜盘归下一交易日'
    else if (tradingDate && tradingDate !== reportDay) pnlNote = '盈亏按所选交易日'
    const dayPnlCny = included ? holding.reportPnl : null
    return {
      ...holding,
      price,
      prevClose,
      valueCny,
      dayPnlCny,
      previousValue,
      dayPnlPct: dayPnlCny != null && previousValue != null && previousValue > 0 ? dayPnlCny / previousValue : null,
      tradingDate,
      pnlNote,
      source: quote?.source ?? series?.source ?? holding.source ?? null,
      confidencePct: quote?.confidencePct ?? holding.confidencePct ?? null,
    }
  }), [historical, holdings, quotes, reportDay, seriesMap])
  const excludedRows = rows.filter((row) => row.dayPnlCny == null).length
  // 日期录入使用默认时刻；有交易的分钟路径是估算，实时金额仍以账本为准。
  const hasDailyTrades = rows.some((row) => row.dailyActivity != null)
  const totalPnl = report?.dailyAmount ?? null
  const dayPct = report?.dailyPct ?? null
  const strategyGroups = useMemo(() => summarizeWatchGroups(rows, staticRows, totalPnl, groupReturns, historical), [rows, staticRows, totalPnl, groupReturns, historical])

  const { chartData, residual, selectedPoints } = useMemo(() => {
    if (historical) return { chartData: [], residual: 0, selectedPoints: null }
    const curveHoldings: CurveHolding[] = rows.map((holding) => ({
      symbol: holding.symbol,
      qty: holding.reportQty,
      rateToCny: holding.reportRate,
      prevClose: holding.reportPrevious,
      trades: holding.dailyActivity?.trades,
    }))
    const holdingBySymbol = new Map(rows.map((row) => [row.symbol, row]))
    const activeSeries = rows.flatMap((holding) => {
      const series = seriesMap.get(holding.quoteSymbol)
      const last = series?.points.at(-1)
      const seriesDay = last && isSgeGoldSymbol(holding.quoteSymbol)
        ? sgeSessionDate(new Date(last.t))
        : seriesTradingDate(series, holding.currency, holding.cls)
      return series && holding.dayPnlCny != null && seriesDay === report?.date
        ? [[holding.symbol, series] as const] : []
    })
    const activeSymbols = new Set(activeSeries.map(([symbol]) => symbol))
    const curveSeries = new Map(
      activeSeries.map(([symbol, series]) => {
        const points = series.points.map((point) => ({ ...point }))
        const current = holdingBySymbol.get(symbol)?.reportPrice
        // 报价轮询可能比分时端点更新；用同一价格替换末点，使曲线末点与顶部/表格完全同口径。
        if (current != null && points.length > 0) points[points.length - 1].price = current
        return [symbol, points] as const
      }),
    )
    const quoteOnlyRows = rows.filter((row) => !activeSymbols.has(row.symbol))
    const constantValueCny = staticValueCny + quoteOnlyRows.reduce((sum, row) => sum + row.valueCny, 0)
    const constantPnlCny = quoteOnlyRows.reduce((sum, row) => sum + (row.dayPnlCny ?? 0), 0)
    // 逐标的序列一次算全，选中不同标的不再重算组合曲线（图中同一时刻只会画一条标的线）
    const curves = buildIntradayCurves(
      curveHoldings,
      curveSeries,
      constantValueCny,
      constantPnlCny,
      new Set(activeSymbols),
    )
    const curve = curves.curve
    const last = curve.at(-1)
    const residual = last && totalPnl != null ? totalPnl - last.pnl : 0
    return {
      chartData: curve.map((point) => ({
        t: point.t,
        time: INTRADAY_TIME_FORMATTER.format(new Date(point.t)),
        pnl: point.pnl,
        value: point.value,
      })),
      residual,
      selectedPoints: curves.series,
    }
  }, [historical, rows, seriesMap, staticValueCny, report?.date, totalPnl])

  // 当日模式下按需拉取所选对比大盘的分时序列，用于在组合分时图上叠加等效盈亏虚线
  useEffect(() => {
    if (historical || !showBenchmarkCurve || !benchmarkSymbol) return
    let alive = true
    const controller = new AbortController()
    const loadBenchmarkIntraday = async () => {
      try {
        const res = await fetch(`/api/intraday?symbols=${encodeURIComponent(benchmarkSymbol)}`, {
          cache: 'no-store',
          signal: controller.signal,
        })
        if (!res.ok) return
        const data = (await res.json()) as { series?: Record<string, IntradaySeries> }
        const s = data.series?.[benchmarkSymbol]
        if (alive && s && s.points.length > 0) {
          setBenchmarkSeriesMap((prev) => ({ ...prev, [benchmarkSymbol]: s }))
        }
      } catch {
        // 指数分时拉取失败静默降级，不影响主组合曲线
      }
    }
    void loadBenchmarkIntraday()
    const timer = setInterval(loadBenchmarkIntraday, POLL_MS)
    return () => {
      alive = false
      controller.abort()
      clearInterval(timer)
    }
  }, [benchmarkSymbol, historical, showBenchmarkCurve])

  // 表格行 ↔ 当日曲线联动：悬停预览、点击（或 Enter/空格）钉住，再点一次取消。
  const [hoveredSymbol, setHoveredSymbol] = useState<string | null>(null)
  const [selectedSymbol, setSelectedSymbol] = useState<string | null>(null)
  const activeSymbol = hoveredSymbol ?? selectedSymbol
  const activeRow = activeSymbol == null ? null : rows.find((row) => row.symbol === activeSymbol) ?? null
  const activeBenchmarkSeries = !historical && showBenchmarkCurve ? benchmarkSeriesMap[benchmarkSymbol] : undefined
  const benchmarkPrevClose = activeBenchmarkSeries?.prevClose ?? indexQuotes[benchmarkSymbol]?.prevClose ?? null
  const portfolioBasisCny = useMemo(() => {
    const firstVal = chartData[0]?.value
    const firstPnl = chartData[0]?.pnl
    if (firstVal != null && firstPnl != null && firstVal - firstPnl > 0) return firstVal - firstPnl
    return totalPnl != null && dayPct != null && Math.abs(dayPct) > 1e-8 ? totalPnl / dayPct : null
  }, [chartData, dayPct, totalPnl])

  const chartPoints = useMemo(() => {
    const assetPoints = selectedPoints?.get(activeSymbol ?? '')
    const bmPoints = activeBenchmarkSeries?.points
    const hasBm = Boolean(bmPoints && bmPoints.length > 0 && benchmarkPrevClose && benchmarkPrevClose > 0 && portfolioBasisCny && portfolioBasisCny > 0)
    if (activeRow == null && !hasBm) return chartData
    let bmIdx = 0
    return chartData.map((point, index) => {
      let benchmarkPnl: number | null = null
      let benchmarkPctValue: number | null = null
      if (hasBm && bmPoints) {
        while (bmIdx + 1 < bmPoints.length && bmPoints[bmIdx + 1].t <= point.t) bmIdx++
        if (bmPoints[bmIdx].t <= point.t + 120_000) {
          benchmarkPctValue = bmPoints[bmIdx].price / benchmarkPrevClose! - 1
          benchmarkPnl = portfolioBasisCny! * benchmarkPctValue
        }
      }
      return {
        ...point,
        assetPnl: activeRow && assetPoints ? (assetPoints[index]?.pnl ?? null) : undefined,
        benchmarkPnl,
        benchmarkPct: benchmarkPctValue,
      }
    })
  }, [activeBenchmarkSeries, activeRow, activeSymbol, benchmarkPrevClose, chartData, portfolioBasisCny, selectedPoints])
  const hasBenchmarkLine = !historical && showBenchmarkCurve && chartPoints.some((p) => 'benchmarkPnl' in p && p.benchmarkPnl != null)

  const investableValue = useMemo(
    () => rows.reduce((sum, row) => sum + row.valueCny, 0) + staticInvestableValueCny,
    [rows, staticInvestableValueCny],
  )
  // 表格行 = 有行情的标的 + 常量计值项（现金/手工估值/在途）。
  // 常量计值项固定列在行情标的之后。
  const allRows = useMemo(() => [
    ...rows.map((row) => ({ ...row, kind: 'market' as const, sortable: true as const })),
    ...staticRows.map((row) => ({
      ...row, kind: 'static' as const, sortable: false as const, dayPnlCny: historical ? row.reportPnl ?? null : null,
    })),
  ], [historical, rows, staticRows])

  const groupCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const row of allRows) {
      if (row.assetId == null) continue
      const name = strategyName(row.strategyGroup)
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
    return counts
  }, [allRows])
  const activePortfolio = portfolio && groupCounts.has(portfolio) ? portfolio : null

  const shownRows = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return allRows.filter((row) => {
      if (needle && !`${row.name} ${row.symbol}`.toLowerCase().includes(needle)) return false
      if (activePortfolio && (row.assetId == null || strategyName(row.strategyGroup) !== activePortfolio)) return false
      if (onlyExcluded && !(row.kind === 'market' && row.dayPnlCny == null)) return false
      return true
    })
  }, [allRows, activePortfolio, onlyExcluded, query])

  const displayRows = useMemo(() => {
    const sortable = shownRows.filter((row) => row.sortable)
    const pinned = shownRows.filter((row) => !row.sortable)
    return [...sortHoldings(sortable, sort), ...pinned]
  }, [shownRows, sort])

  const hasFilter = query.trim() !== '' || activePortfolio != null || onlyExcluded
  const filterValue: HoldingFilterValue = { query, portfolio: activePortfolio, onlyExcluded }
  const canCompareIntraday = chartData.length > 1
  const pnlTone = totalPnl == null ? 'text-ink-faint' : totalPnl >= 0 ? 'text-up' : 'text-down'
  const tableRows = hasFilter || showAllRows ? displayRows : displayRows.slice(0, COLLAPSED_ROW_COUNT)
  const hiddenRowCount = displayRows.length - tableRows.length
  const valuationTitle = historical ? '当日估值' : '实时估值'
  const priceLabel = historical ? '估值价格' : '现价'

  function applyFilter(next: HoldingFilterValue) {
    setQuery(next.query)
    setPortfolio(next.portfolio)
    setOnlyExcluded(next.onlyExcluded)
    writeUrl(next, sort)
  }

  /** 列头点击：基于当前状态算下一档，避免用可能滞后的 state 再算一次。 */
  function applySortKey(key: HoldingSortKey) {
    applySort(toggleHoldingSort(sort, key))
  }

  function applySort(next: HoldingSort) {
    setSort(next)
    writeUrl(filterValue, next)
  }

  useEffect(() => {
    const saved = window.localStorage.getItem('portfolio-watch-benchmark')
    if (saved && INDEX_MARKETS.some((m) => m.indices.some((i) => i.symbol === saved))) {
      setBenchmarkSymbol(saved)
    }
  }, [])

  function selectBenchmark(symbol: string) {
    setBenchmarkSymbol(symbol)
    window.localStorage.setItem('portfolio-watch-benchmark', symbol)
  }

  const allBenchmarkOptions = useMemo(
    () => INDEX_MARKETS.flatMap((market) => market.indices.map((idx) => ({ ...idx, marketLabel: market.label }))),
    [],
  )
  const activeBenchmarkOption = allBenchmarkOptions.find((item) => item.symbol === benchmarkSymbol) ?? allBenchmarkOptions[1]
  const activeBenchmarkQuote = indexQuotes[activeBenchmarkOption.symbol]
  const benchmarkClosed = Boolean(historical && reportDay && activeBenchmarkQuote?.tradingDate && activeBenchmarkQuote.tradingDate !== reportDay)
  const benchmarkPct = activeBenchmarkQuote && activeBenchmarkQuote.prevClose > 0 && !benchmarkClosed
    ? (activeBenchmarkQuote.price - activeBenchmarkQuote.prevClose) / activeBenchmarkQuote.prevClose
    : null
  const excessPct = dayPct != null && benchmarkPct != null ? dayPct - benchmarkPct : null

  return (
    <div className="page-shell watch-workbench">
      <header className="watch-workbench-header">
        <h1 className="page-title">看盘</h1>
        <WatchDateNavigation dates={dates} today={loadedDay} />
      </header>

      <WatchDomainNav active="watch" />

      <MarketIndexBoard
        date={historical ? reportDay : undefined}
        portfolioDayPct={dayPct}
        selectedSymbol={activeBenchmarkOption.symbol}
        onSelectSymbol={selectBenchmark}
        onQuotesChange={setIndexQuotes}
      />

      <section className="watch-monitor-grid" aria-labelledby="watch-today-title">
        <div className="watch-chart-panel">
          <div className="watch-panel-heading">
            <h2 id="watch-today-title">组合当日盈亏</h2>
            <span>{historical && totalPnl == null ? '所选日期' : '市场交易日'} {reportDay && <time dateTime={reportDay} data-testid="watch-trading-day">{reportDay}</time>}</span>
          </div>
          <div className="watch-workbench-result">
            <strong className={cx('num', pnlTone)} data-testid="watch-today-pnl" data-amount={totalPnl?.toFixed(2)}>
              {totalPnl == null ? '—' : fmtCNY(totalPnl, { sign: true })}
            </strong>
            <span className={cx('num', dayPct == null ? 'text-ink-faint' : pnlTone)}>
              {fmtPct(dayPct, { sign: true })}
            </span>
          </div>
          <div className="watch-benchmark-compare" data-testid="watch-benchmark-compare">
            <label className="inline-flex items-center gap-1.5">
              <span>大盘对比</span>
              <select
                aria-label="选择对比大盘指数"
                value={activeBenchmarkOption.symbol}
                onChange={(event) => selectBenchmark(event.target.value)}
                className="watch-benchmark-select"
              >
                {allBenchmarkOptions.map((item) => (
                  <option key={item.symbol} value={item.symbol}>
                    {item.label}（{item.marketLabel}）
                  </option>
                ))}
              </select>
            </label>
            {benchmarkClosed ? (
              <span className="text-ink-faint">该日休市（沿用 {activeBenchmarkQuote?.tradingDate} 收盘）</span>
            ) : benchmarkPct != null ? (
              <>
                <span className={cx('num', benchmarkPct >= 0 ? 'text-up' : 'text-down')}>
                  指数 {fmtPct(benchmarkPct, { sign: true })}
                </span>
                {excessPct != null && (
                  <span className={cx('watch-benchmark-alpha num', excessPct >= 0 ? 'text-up' : 'text-down')}>
                    {excessPct >= 0 ? '跑赢大盘' : '跑输大盘'} {fmtPct(excessPct, { sign: true })}
                  </span>
                )}
              </>
            ) : (
              <span className="text-ink-faint">指数数据读取中或暂无报价</span>
            )}
            {!historical && (
              <label className="ml-auto inline-flex cursor-pointer items-center gap-1.5 text-[12px] text-ink-dim">
                <input
                  type="checkbox"
                  checked={showBenchmarkCurve}
                  onChange={(event) => setShowBenchmarkCurve(event.target.checked)}
                  className="accent-[#79bfff]"
                />
                叠加分时曲线
              </label>
            )}
          </div>
          <div className="watch-chart-evidence">
            {report ? <span>{valuationStatusText(report)}</span> : historical && <span>该日期暂无收益记录</span>}
            {!historical && asOf && <span>更新于 {fmtDateTime(asOf)}</span>}
            {(totalPnl != null || !historical) && excludedRows > 0 && (
              <a href="#watch-valuation" className="watch-pnl-note">{excludedRows} 项未计入{historical ? '当日' : '今日'}盈亏 →</a>
            )}
            {!historical && hasDailyTrades && <span>曲线按成交时间估算 · 盈亏含账本费用</span>}
            {Math.abs(residual) >= 0.01 && <span>分时按行情估算</span>}
          </div>
          {!historical && <div className="watch-chart">
            {canCompareIntraday ? (
              <>
                <IntradayChart
                  data={chartPoints}
                  assetName={activeRow?.name}
                  showAsset={activeRow != null}
                  benchmarkName={activeBenchmarkOption.label}
                  showBenchmark={hasBenchmarkLine}
                  estimated={hasDailyTrades || Math.abs(residual) >= 0.01}
                />
                {/* 预览与提示共用一行，悬停时保持图表高度不变。 */}
                <div className="watch-chart-legend">
                  {activeRow ? (
                    <div className="watch-chart-selection" data-testid="watch-chart-asset" data-symbol={activeRow.symbol}>
                      <span className="truncate" title={activeRow.name}>
                        {activeRow.name} · 当日 {activeRow.dayPnlCny != null ? fmtCNY(activeRow.dayPnlCny, { sign: true }) : '无数据'}
                      </span>
                      {selectedSymbol === activeRow.symbol && (
                        <button type="button" onClick={() => setSelectedSymbol(null)} className="text-ink-faint transition-colors hover:text-ink">
                          取消选中 ×
                        </button>
                      )}
                    </div>
                  ) : <span>点选下方持仓叠加曲线</span>}
                </div>
              </>
            ) : (
              <div data-testid="watch-chart-empty" className="flex min-h-28 items-center justify-center text-xs text-ink-faint">
                {rows.length === 0 ? '暂无行情类持仓' : '所选交易日暂无分时行情'}
              </div>
            )}
          </div>}
        </div>
      </section>

      <StrategyGroups {...strategyGroups} date={reportDay} historical={historical} requestedGroup={searchParams.get('group')} />

      <Panel
        title={valuationTitle}
        id="watch-valuation"
        bodyClassName="p-0"
        right={<span className="text-right text-xs text-ink-dim">可投资组合 <b className="num">{historical ? report ? fmtCNY(report.netWorth) : '—' : fmtCNY(investableValue)}</b></span>}
      >
        <HoldingFilterBar value={filterValue} groupCounts={groupCounts} matched={shownRows.length} total={allRows.length} onChange={applyFilter} />
        <div className="mobile-holdings" aria-label={`手机${valuationTitle}`}>
          <div className="mobile-holding-sort" role="group" aria-label="看盘排序">
            <SortHeader label="当日盈亏" sortKey="dayPnl" sort={sort} onClick={() => applySortKey('dayPnl')} />
            <SortHeader label="市值" sortKey="value" sort={sort} onClick={() => applySortKey('value')} />
            <SortHeader label="名称" sortKey="name" sort={sort} onClick={() => applySort('name-asc')} />
          </div>
          {displayRows.length === 0 && <p className="mobile-holding-empty">未找到匹配标的</p>}
          <ul className="mobile-holding-list">
            {tableRows.map((r) => (
              <li key={r.assetId ?? r.symbol} className={cx('mobile-holding-item', r.kind === 'market' && activeSymbol === r.symbol && 'watch-row-active')}>
                <div className="mobile-holding-heading">
                  {r.assetId ? <Link href={`/positions/${r.assetId}`}>{r.name}</Link> : <strong>{r.name}</strong>}
                  <small className="num">{r.symbol}</small>
                  {!historical && qdiiBadges?.[r.symbol]?.effectivePremiumRate != null && (
                    <Link
                      href="/thermometer/qdii"
                      className="num text-[12px] text-amber"
                      title="点击查看 QDII 溢价监控"
                    >
                      溢价 {fmtPct(qdiiBadges[r.symbol].effectivePremiumRate!, { sign: true })}
                    </Link>
                  )}
                </div>
                <dl className="mobile-holding-metrics">
                  <div><dt>市值（人民币）</dt><dd className="num">{fmtCNY(r.valueCny)}</dd></div>
                  <div><dt>当日盈亏</dt><dd className={cx('num', r.dayPnlCny == null ? 'text-ink-faint' : r.dayPnlCny >= 0 ? 'text-up' : 'text-down')}>
                    {r.dayPnlCny != null ? fmtCNY(r.dayPnlCny, { sign: true }) : '—'}
                  </dd></div>
                </dl>
                {r.kind === 'market' ? (
                  <>
                    <div className="mobile-holding-meta">
                      {r.dayPnlPct != null && <span className={r.dayPnlPct >= 0 ? 'text-up' : 'text-down'}>{fmtPct(r.dayPnlPct, { sign: true })}</span>}
                      {r.source ? <MarketSourceTag source={r.source} confidencePct={r.confidencePct} /> : <PositionSourceTag priceSource={r.priceSource} />}
                    </div>
                    {r.pnlNote && <p className="mobile-holding-note">{r.pnlNote}</p>}
                    <details className="mobile-holding-details">
                      <summary>行情明细</summary>
                      <dl>
                        <div><dt>数量</dt><dd className="num">{fmtQty(r.qty)}</dd></div>
                        <div><dt>{priceLabel}（{r.currency}）</dt><dd className="num">{r.price == null ? '—' : fmtMoney(r.price, r.currency)}</dd></div>
                        <div><dt>昨收（{r.currency}）</dt><dd className="num">{r.prevClose == null ? '—' : fmtMoney(r.prevClose, r.currency)}</dd></div>
                        <div><dt>行情交易日</dt><dd className="num">{r.tradingDate ?? '—'}</dd></div>
                      </dl>
                    </details>
                    {canCompareIntraday && <button type="button" className="mobile-chart-toggle" aria-pressed={selectedSymbol === r.symbol} onClick={() => setSelectedSymbol((current) => current === r.symbol ? null : r.symbol)}>
                      {selectedSymbol === r.symbol ? '取消分时叠加' : '叠加分时曲线'}
                    </button>}
                  </>
                ) : <div className="mobile-holding-note">{r.note}<div>{r.sourceLabel ?? <PositionSourceTag priceSource={r.priceSource} />}</div></div>}
              </li>
            ))}
          </ul>
        </div>
        <TableScroll className="watch-desktop-table" label={historical ? '看盘当日持仓估值表' : '看盘持仓实时估值表（点列头排序，点行在曲线上叠加该标的）'}>
          <table className="watch-valuation-table" data-testid="watch-valuation-table">
            <caption className="sr-only">{valuationTitle}明细</caption>
            <thead>
              <tr className="border-b border-line text-left text-[12px] tracking-wider text-ink-faint">
                <th scope="col" className="px-4 py-2.5 font-normal" aria-sort={holdingAriaSort(sort, 'name')}>
                  <SortHeader label="资产" sortKey="name" sort={sort} onClick={() => applySort('name-asc')} />
                </th>
                <th scope="col" aria-sort={holdingAriaSort(sort, 'dayPnl')} className="px-2 py-2.5 text-right font-normal">
                  <SortHeader label={HOLDING_SORT_HEADERS.dayPnl} sortKey="dayPnl" sort={sort} className="justify-end" onClick={() => applySortKey('dayPnl')} />
                </th>
                <th scope="col" aria-sort={holdingAriaSort(sort, 'value')} className="px-2 py-2.5 text-right font-normal">
                  <SortHeader label={HOLDING_SORT_HEADERS.value} sortKey="value" sort={sort} className="justify-end" onClick={() => applySortKey('value')} />
                </th>
                <th scope="col" className="px-2 py-2.5 text-right font-normal">数量</th>
                <th scope="col" className="px-2 py-2.5 text-right font-normal">{priceLabel}</th>
                <th scope="col" className="px-2 py-2.5 text-right font-normal">昨收</th>
                <th scope="col" className="px-2 py-2.5 text-right font-normal">行情交易日</th>
                <th scope="col" className="px-4 py-2.5 text-right font-normal">来源</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line/60">
              {displayRows.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-[13px] text-ink-faint">
                    当前筛选下没有标的
                    {hasFilter && <button type="button" onClick={() => applyFilter({ query: '', portfolio: null, onlyExcluded: false })} className="ml-3 text-ink-dim transition-colors hover:text-ink">清除筛选</button>}
                  </td>
                </tr>
              )}
              {tableRows.map((r) => r.kind === 'market' ? (
              <tr
                key={r.assetId}
                data-testid="watch-row"
                data-symbol={r.symbol}
                aria-selected={selectedSymbol === r.symbol}
                data-chart-enabled={canCompareIntraday ? 'true' : 'false'}
                className={cx(
                  'transition-colors hover:bg-panel2/50',
                  canCompareIntraday ? 'cursor-pointer' : 'cursor-default',
                  activeSymbol === r.symbol && 'watch-row-active',
                )}
                onMouseEnter={() => { if (canCompareIntraday) setHoveredSymbol(r.symbol) }}
                onMouseLeave={() => setHoveredSymbol((current) => (current === r.symbol ? null : current))}
                onClick={() => { if (canCompareIntraday) setSelectedSymbol((current) => (current === r.symbol ? null : r.symbol)) }}
                onKeyDown={(event) => {
                  if (!canCompareIntraday) return
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    setSelectedSymbol((current) => (current === r.symbol ? null : r.symbol))
                  }
                }}
                tabIndex={canCompareIntraday ? 0 : -1}
                title={historical ? undefined : canCompareIntraday ? '点击在曲线上叠加该标的当日盈亏，再点一次取消' : '今日没有可对比的分时曲线'}
              >
                <td className="px-4 py-2.5">
                  {/* 资产名仍是详情入口：点链接只跳转，不触发整行的曲线联动 */}
                  <Link
                    href={`/positions/${r.assetId}`}
                    onClick={(event) => event.stopPropagation()}
                    className="text-ink transition-colors hover:text-accent"
                  >
                    {r.name}
                  </Link>
                  <div className="num text-[12px] text-ink-faint">
                    {r.symbol}
                    {!historical && qdiiBadges?.[r.symbol]?.effectivePremiumRate != null && (
                      <Link
                        href="/thermometer/qdii"
                        onClick={(event) => event.stopPropagation()}
                        className="ml-1.5 text-amber transition-colors hover:text-accent"
                        title={qdiiBadges[r.symbol].futuresApplied ? '实时估溢价（含美股期指修正），点击查看 QDII 溢价监控' : '交易所 IOPV 溢价率，点击查看 QDII 溢价监控'}
                      >
                        溢价 {fmtPct(qdiiBadges[r.symbol].effectivePremiumRate!, { sign: true })}
                      </Link>
                    )}
                  </div>
                </td>
                <td className={cx('watch-pnl-cell num px-2 py-2.5 text-right', r.dayPnlCny == null ? 'text-ink-faint' : r.dayPnlCny >= 0 ? 'text-up' : 'text-down')}>
                  {r.dayPnlCny != null ? fmtCNY(r.dayPnlCny, { sign: true }) : '—'}
                  {r.dayPnlPct != null && <div className="text-xs font-normal opacity-80">{fmtPct(r.dayPnlPct, { sign: true })}</div>}
                </td>
                <td className="num px-2 py-2.5 text-right text-ink">{fmtCNY(r.valueCny)}</td>
                <td className="num px-2 py-2.5 text-right text-ink-dim">{fmtQty(r.qty)}</td>
                <td className="num px-2 py-2.5 text-right">{r.price != null ? fmtMoney(r.price, r.currency) : '—'}</td>
                <td className="num px-2 py-2.5 text-right text-ink-dim">{r.prevClose != null ? fmtMoney(r.prevClose, r.currency) : '—'}</td>
                <td className="px-2 py-2.5 text-right text-xs text-ink-dim">
                  {r.tradingDate ? <time dateTime={r.tradingDate}>{r.tradingDate}</time> : '—'}
                  {r.pnlNote && <span className="block text-ink-faint">{r.pnlNote}</span>}
                </td>
                <td className="px-4 py-2.5 text-right">
                  {r.source ? (
                    <MarketSourceTag source={r.source} confidencePct={r.confidencePct} />
                  ) : (
                    <PositionSourceTag priceSource={r.priceSource} />
                  )}
                </td>
              </tr>
              ) : (
              <tr key={r.assetId ?? r.symbol} className="opacity-60 transition-colors hover:bg-panel2/50">
                <td className="px-4 py-2.5">
                  {r.assetId ? (
                    <Link href={`/positions/${r.assetId}`} className="text-ink-dim transition-colors hover:text-accent">{r.name}</Link>
                  ) : <span className="text-ink-dim">{r.name}</span>}
                  <div className="num text-[12px] text-ink-faint">
                    {r.symbol}
                    {!historical && qdiiBadges?.[r.symbol]?.effectivePremiumRate != null && (
                      <Link
                        href="/thermometer/qdii"
                        onClick={(event) => event.stopPropagation()}
                        className="ml-1.5 text-amber transition-colors hover:text-accent"
                        title={qdiiBadges[r.symbol].futuresApplied ? '实时估溢价（含美股期指修正），点击查看 QDII 溢价监控' : '交易所 IOPV 溢价率，点击查看 QDII 溢价监控'}
                      >
                        溢价 {fmtPct(qdiiBadges[r.symbol].effectivePremiumRate!, { sign: true })}
                      </Link>
                    )}
                  </div>
                </td>
                <td className={cx('num px-2 py-2.5 text-right', r.dayPnlCny == null ? 'text-ink-faint' : r.dayPnlCny >= 0 ? 'text-up' : 'text-down')}>
                  {r.dayPnlCny != null ? fmtCNY(r.dayPnlCny, { sign: true }) : '—'}
                </td>
                <td className="num px-2 py-2.5 text-right text-ink-dim">{fmtCNY(r.valueCny)}</td>
                <td className="px-2 py-2.5 text-right" colSpan={4}>
                  <span className="text-[12px] text-ink-faint">{r.note}</span>
                </td>
                <td className="px-4 py-2.5 text-right">
                  {r.sourceLabel
                    ? <span className="text-[12px] text-ink-faint">{r.sourceLabel}</span>
                    : <PositionSourceTag priceSource={r.priceSource} />}
                </td>
              </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
        <div className="watch-table-foot">
          <span className="num">共 {displayRows.length} 项{hiddenRowCount > 0 ? ` · 当前显示 ${tableRows.length} 项` : ''}</span>
          <div>
            {!hasFilter && displayRows.length > COLLAPSED_ROW_COUNT && (
              <button type="button" aria-expanded={showAllRows} onClick={() => setShowAllRows((expanded) => !expanded)}>
                {showAllRows ? '收起列表' : `展开全部 ${displayRows.length} 项`}
              </button>
            )}
            <Link href="/positions">打开完整持仓 →</Link>
          </div>
        </div>
      </Panel>
    </div>
  )
}
