'use client'

import { useMemo, useState, type FormEvent } from 'react'
import {
  performanceBetween,
  performancePresetRange,
  type PerformancePoint,
} from '@/lib/engine/period-performance'
import { alignBenchmark, DEFAULT_BENCHMARK_SYMBOL, type LoadedBenchmark } from '@/lib/engine/benchmark'
import { RISK_FREE_ANNUAL, riskMetrics } from '@/lib/engine/risk'
import { dateKeyAt } from '@/lib/engine/watch-market'
import { HISTORY_RANGE_OPTIONS, DEFAULT_HISTORY_RANGE, historyPresetOf } from '@/lib/preferences'
import { cx, fmtCNY } from '@/lib/format'
import { btnCls, inputCls } from '@/components/ui/fields'
import { PortfolioMoneyChart, PortfolioPctChart } from '@/components/ui/charts'
import { ReturnsCalendar } from '@/components/review/returns-calendar'
import { HashOpenDetails } from '@/components/ui/hash-open-details'
import { reviewRange } from '@/lib/engine/review'
import { valuationStatusText } from '@/components/ui/valuation-status-text'

type HistoryPreset = typeof HISTORY_RANGE_OPTIONS[number]['value']

const CHART_TABS = [
  { value: 'RETURN', label: '收益率曲线' },
  { value: 'AMOUNT', label: '累计收益曲线' },
  { value: 'WEALTH', label: '资产趋势' },
] as const

type ChartTab = (typeof CHART_TABS)[number]['value']

function signedPct(value: number): string {
  return `${value > 0 ? '+' : ''}${(value * 100).toFixed(2)}%`
}

export function PortfolioHistory({
  series,
  activeTradingDay,
  benchmarks = [],
  initialPreset,
  initialMonth,
  scopeLabel,
  assetIds,
}: {
  series: PerformancePoint[]
  activeTradingDay?: string
  benchmarks?: LoadedBenchmark[]
  initialPreset?: string
  initialMonth?: string
  scopeLabel?: string
  assetIds?: string[]
}) {
  const now = new Date()
  const todayKey = dateKeyAt(now)
  const reportingNow = activeTradingDay ? new Date(`${activeTradingDay}T12:00:00+08:00`) : now
  const earliestDate = series[0]?.date ?? todayKey
  const initialCustomRange = initialMonth ? reviewRange('THIS_MONTH', now, initialMonth) : performancePresetRange('THIS_MONTH', reportingNow, earliestDate)
  const initialPresetKey = historyPresetOf(initialPreset) ?? DEFAULT_HISTORY_RANGE
  const [preset, setPreset] = useState<HistoryPreset>(initialPresetKey)
  const [selectedMonth, setSelectedMonth] = useState(initialMonth && initialMonth !== dateKeyAt(reportingNow).slice(0, 7) ? initialMonth : null)
  const [chartTab, setChartTab] = useState<ChartTab>('RETURN')
  const [customOpen, setCustomOpen] = useState(false)
  const [draftStart, setDraftStart] = useState(initialCustomRange.startDate)
  const [draftEnd, setDraftEnd] = useState(initialCustomRange.endDate)
  const [customRange, setCustomRange] = useState<{ startDate: string; endDate: string } | null>(null)
  const [error, setError] = useState<string | null>(null)

  const range = customRange
    ? { label: '自定义', ...customRange }
    : selectedMonth ? reviewRange('THIS_MONTH', now, selectedMonth) : performancePresetRange(preset, reportingNow, earliestDate)
  const performance = useMemo(
    () => performanceBetween(series, range.startDate, range.endDate, range.label),
    [series, range.endDate, range.label, range.startDate],
  )

  function selectPreset(next: HistoryPreset) {
    setPreset(next)
    setSelectedMonth(null)
    setCustomRange(null)
    setCustomOpen(false)
    setError(null)
  }

  function applyCustomRange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (draftStart > draftEnd) {
      setError('开始日期不能晚于结束日期，请调整后重试。')
      return
    }
    const next = performanceBetween(series, draftStart, draftEnd, '自定义')
    if (next.endDate == null) {
      setError('该日期范围内没有历史快照，请选择有记录的日期。')
      return
    }
    setCustomRange({ startDate: draftStart, endDate: draftEnd })
    setError(null)
  }

  const observedDays = performance.curve.filter((point) => point.dailyAmount != null).length
  const hasReturnObservations = performance.curve.some((point) => point.dailyPct != null)
  const amount = observedDays > 0 ? performance.amount : null
  const pct = hasReturnObservations ? performance.pct : null
  const hasHistory = performance.endDate != null
  const unsettledRows = performance.curve.filter((point) => point.valuationStatus === 'PARTIAL' || point.valuationStatus === 'NO_UPDATE')
  const endPoint = performance.curve.at(-1)

  // 风险三指标与基准对齐：与所选区间同口径，随周期切换即时重算
  const risk = useMemo(() => riskMetrics(performance.curve), [performance])
  const [benchmarkSymbol, setBenchmarkSymbol] = useState(DEFAULT_BENCHMARK_SYMBOL)
  const activeBenchmark = benchmarks.find((item) => item.symbol === benchmarkSymbol) ?? benchmarks[0] ?? null
  const benchCurve = useMemo(
    () => alignBenchmark(performance.curve.map((point) => point.date), activeBenchmark?.points ?? []),
    [activeBenchmark, performance],
  )
  const benchValidCount = benchCurve.filter((value) => value != null).length
  const mwrTotal = hasReturnObservations ? endPoint?.mwrPct ?? null : null
  const hasBenchmark = benchValidCount > 1
  const benchmarkTotal = hasBenchmark ? benchCurve[benchCurve.length - 1] : null
  const chartData = useMemo(
    () => performance.curve.map((point, index) => ({ ...point, benchPct: hasBenchmark ? benchCurve[index] : null })),
    [benchCurve, hasBenchmark, performance],
  )

  return (
    <section className="portfolio-history" aria-labelledby="portfolio-history-title">
      <header className="portfolio-history-header">
        <div>
          <h2 id="portfolio-history-title">{scopeLabel ? `${scopeLabel} · 历史收益` : '组合历史收益'}</h2>
          <p>{scopeLabel ? '按市场交易日及当前分组成员统计' : '按市场交易日统计'}</p>
        </div>
        {hasHistory && (
          <div className="portfolio-history-period num" aria-live="polite">
            {performance.startDate} — {performance.endDate}
            <small>{observedDays} 个收益交易日{endPoint && ` · 期末${valuationStatusText(endPoint)}`}</small>
            {performance.twrStatus === 'INVALID_CAPITAL' && <small>区间内缺少可链接的收益率</small>}
          </div>
        )}
      </header>

      <div className="history-mobile-period mobile-only">
        <label>
          <span>收益周期</span>
          <select aria-label="选择收益周期" value={customOpen || customRange ? 'CUSTOM' : selectedMonth ? 'MONTH' : preset} onChange={(event) => {
            if (event.target.value === 'CUSTOM') setCustomOpen(true)
            else if (event.target.value === 'MONTH') {
              setCustomOpen(false)
              setCustomRange(null)
              setError(null)
            }
            else selectPreset(event.target.value as HistoryPreset)
          }}>
            {HISTORY_RANGE_OPTIONS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
            {selectedMonth && <option value="MONTH">{selectedMonth}</option>}
            <option value="CUSTOM">自定义</option>
          </select>
        </label>
      </div>
      <div className="history-range-controls history-desktop-period" role="group" aria-label="收益查询周期">
        {HISTORY_RANGE_OPTIONS.map((item) => (
          <button
            key={item.value}
            type="button"
            aria-pressed={!customRange && !selectedMonth && preset === item.value}
            className="history-range-button"
            onClick={() => selectPreset(item.value)}
          >
            {item.label}
          </button>
        ))}
        <button
          type="button"
          aria-expanded={customOpen}
          aria-pressed={customRange != null}
          className="history-range-button"
          onClick={() => {
            setCustomOpen((open) => !open)
            setError(null)
          }}
        >
          自定义
        </button>
      </div>

      {customOpen && (
        <form className="history-date-form" onSubmit={applyCustomRange} noValidate>
          <label>
            <span>开始日期</span>
            <input
              type="date"
              required
              min={earliestDate}
              max={todayKey}
              value={draftStart}
              className={inputCls}
              onChange={(event) => setDraftStart(event.target.value)}
            />
          </label>
          <label>
            <span>结束日期</span>
            <input
              type="date"
              required
              min={earliestDate}
              max={todayKey}
              value={draftEnd}
              className={inputCls}
              onChange={(event) => setDraftEnd(event.target.value)}
            />
          </label>
          <button type="submit" className={btnCls}>查询</button>
          {error && <p className="history-date-error" role="alert">{error}</p>}
        </form>
      )}

      {hasHistory ? (
        <>
          <div className="history-metrics" aria-label={`${performance.label}收益摘要`}>
            <div>
              <span>收益金额</span>
              <strong className={cx('num', amount == null ? 'text-ink-faint' : amount >= 0 ? 'text-up' : 'text-down')}>
                {amount == null ? '—' : fmtCNY(amount, { sign: true })}
              </strong>
            </div>
            <div>
              <span>时间加权收益率</span>
              <strong className={cx('num', pct == null ? 'text-ink-faint' : pct >= 0 ? 'text-up' : 'text-down')}>
                {pct == null ? '—' : signedPct(pct)}
              </strong>
            </div>
            <div>
              <span>同期净投入</span>
              <strong className="num">{performance.netFlow == null ? '—' : fmtCNY(performance.netFlow, { sign: true })}</strong>
            </div>
            <div>
              <span>最大回撤</span>
              <strong className={cx('num', !hasReturnObservations || risk.maxDrawdown == null ? 'text-ink-faint' : 'text-down')}>
                {!hasReturnObservations || risk.maxDrawdown == null ? '—' : signedPct(risk.maxDrawdown)}
              </strong>
            </div>
          </div>

          {unsettledRows.length > 0 && (
            <p className="history-valuation-warning" role="status">
              {unsettledRows.length} 个估值日数据未齐，收益将在行情或官方净值补齐后重算。
            </p>
          )}

          <div className="asset-history-views">
            <HashOpenDetails
              id="history-chart"
              className="watch-history-details"
              initiallyOpen
              summary={<span>收益率曲线</span>}
            >
              <div className="history-chart-surface">
                <div className="history-range-controls history-chart-tabs" role="group" aria-label="历史收益图表视图">
                  {CHART_TABS.map((tab) => (
                    <button
                      key={tab.value}
                      type="button"
                      aria-pressed={chartTab === tab.value}
                      className="history-range-button"
                      onClick={() => setChartTab(tab.value)}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
                {chartTab === 'RETURN' && activeBenchmark && (
                  <>
                    <div className="history-mobile-benchmark mobile-only">
                      <label>
                        <span>对比基准</span>
                        <select aria-label="选择对比基准" value={activeBenchmark.symbol} onChange={(event) => setBenchmarkSymbol(event.target.value)}>
                          {benchmarks.map((item) => <option key={item.symbol} value={item.symbol}>{item.label}</option>)}
                        </select>
                      </label>
                    </div>
                    <div className="history-range-controls history-benchmark-controls" role="group" aria-label="基准指数">
                      <span className="self-center text-[13px] text-ink-faint">对比基准</span>
                      {benchmarks.map((item) => (
                        <button
                          key={item.symbol}
                          type="button"
                          aria-pressed={activeBenchmark.symbol === item.symbol}
                          className="history-range-button"
                          onClick={() => setBenchmarkSymbol(item.symbol)}
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                  </>
                )}
                <div className="history-chart-legend">
                  {chartTab === 'RETURN' && (
                    <>
                      <span className="history-legend-item">
                        <i className="history-legend-rate" aria-hidden="true" />
                        时间加权
                      </span>
                      <span className="history-legend-item">
                        <i className="history-legend-mwr" aria-hidden="true" />
                        资金加权
                      </span>
                      {hasBenchmark && activeBenchmark && (
                        <span className="history-legend-item">
                          <i className="history-legend-bench" aria-hidden="true" />
                          {activeBenchmark.label}基准
                        </span>
                      )}
                    </>
                  )}
                  {chartTab === 'AMOUNT' && (
                    <span className="history-legend-item">
                      <i className="history-legend-mwr" aria-hidden="true" />
                      累计收益金额
                    </span>
                  )}
                  {chartTab === 'WEALTH' && (
                    <span className="history-legend-item">
                      <i className="history-legend-rate" aria-hidden="true" />
                      可投资资产
                    </span>
                  )}
                </div>
                <div
                  role="img"
                  aria-label={
                    chartTab === 'RETURN'
                      ? `${performance.startDate} 至 ${performance.endDate}，累计时间加权收益率 ${pct == null ? '无法计算' : signedPct(pct)}，累计资金加权收益率 ${mwrTotal == null ? '无法计算' : signedPct(mwrTotal)}`
                      : chartTab === 'AMOUNT'
                        ? `${performance.startDate} 至 ${performance.endDate}，累计收益金额 ${amount == null ? '无法计算' : fmtCNY(amount, { sign: true })}`
                        : `${performance.startDate} 至 ${performance.endDate}，期末可投资资产 ${performance.endNetWorth == null ? '无法计算' : fmtCNY(performance.endNetWorth)}`
                  }
                >
                  {chartTab === 'RETURN' && (
                    hasReturnObservations ? <PortfolioPctChart data={chartData} benchmarkLabel={activeBenchmark?.label ?? '基准'} />
                      : <p className="history-chart-empty">该区间没有可计算的收益率。</p>
                  )}
                  {chartTab === 'AMOUNT' && (
                    amount != null ? <PortfolioMoneyChart data={chartData} dataKey="amount" name="累计收益金额" />
                      : <p className="history-chart-empty">该区间没有新的有效估值。</p>
                  )}
                  {chartTab === 'WEALTH' && (
                    chartData.length > 1 ? <PortfolioMoneyChart data={chartData} dataKey="netWorth" name="可投资资产" />
                      : <p className="history-chart-empty">至少需要两个估值日期才能绘制趋势。</p>
                  )}
                </div>
              </div>
            </HashOpenDetails>
            <HashOpenDetails
              id="history-calendar"
              className="watch-history-details"
              initiallyOpen
              summary={<span>收益日历</span>}
            >
              <ReturnsCalendar
                key={`${scopeLabel ?? 'all'}:${selectedMonth ?? 'latest'}`}
                series={series}
                benchmark={activeBenchmark}
                todayKey={todayKey}
                activeTradingDay={activeTradingDay}
                initialMonth={selectedMonth ?? undefined}
                assetIds={assetIds}
              />
            </HashOpenDetails>
          </div>
          <HashOpenDetails id="history-evidence" className="watch-history-details" summary={<span>区间对账与风险指标</span>}>
            <div className="history-metrics history-secondary-metrics">
              <div>
                <span>期初可投资资产</span>
                <strong className="num">{performance.baseNetWorth == null ? '—' : fmtCNY(performance.baseNetWorth)}</strong>
              </div>
              <div>
                <span>期末可投资资产</span>
                <strong className="num">{performance.endNetWorth == null ? '—' : fmtCNY(performance.endNetWorth)}</strong>
              </div>
              <div>
                <span>{`同期${activeBenchmark?.label ?? '基准'}`}</span>
                <strong className={cx('num', benchmarkTotal == null ? 'text-ink-faint' : benchmarkTotal >= 0 ? 'text-up' : 'text-down')}>
                  {benchmarkTotal == null ? '—' : signedPct(benchmarkTotal)}
                </strong>
              </div>
              <div>
                <span>年化波动率</span>
                <strong className={cx('num', risk.volatility == null && 'text-ink-faint')}>
                  {risk.volatility == null ? '—' : `${(risk.volatility * 100).toFixed(1)}%`}
                </strong>
              </div>
              <div>
                <span>夏普比率</span>
                <strong className={cx('num', risk.sharpe == null && 'text-ink-faint')}>
                  {risk.sharpe == null ? '—' : risk.sharpe.toFixed(2)}
                </strong>
              </div>
            </div>

            <p className="history-method-note">
              交易日盈亏为资产变动扣除净投入。收盘价或基金净值未齐时显示估值状态。期初估值日为 {performance.basisDate ?? '—'}。
              资金加权收益率按区间修正迪茨法（Modified Dietz）计算，累计收益除以区间内按资金停留天数加权的平均投入本金，反映出入金时点对实际资金体验的影响；时间加权收益率则剔除出入金影响，衡量组合本身表现。
              最大回撤为区间内净值峰值到谷底的最大跌幅；波动率按日收益样本标准差 × √252 年化；夏普比率的无风险利率按 {`${(RISK_FREE_ANNUAL * 100).toFixed(0)}%`} 假设。
            </p>
          </HashOpenDetails>
        </>
      ) : (
        <>
          <p className="history-empty">{series.length === 0 ? '暂无历史估值。录入流水后可查看历史收益。' : '该区间没有历史估值，可切换周期或查看下方日历。'}</p>
          {series.length > 0 && (
            <HashOpenDetails id="history-calendar" className="watch-history-details" initiallyOpen summary={<span>收益日历</span>}>
              <ReturnsCalendar series={series} benchmark={activeBenchmark} todayKey={todayKey} activeTradingDay={activeTradingDay} initialMonth={selectedMonth ?? undefined} assetIds={assetIds} />
            </HashOpenDetails>
          )}
        </>
      )}
    </section>
  )
}
