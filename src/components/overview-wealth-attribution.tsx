'use client'

import { useMemo, useState } from 'react'
import { cx, fmtCNY, fmtDate, fmtPct } from '@/lib/format'

export interface AttributionSeriesPoint {
  date: string
  netWorth: number
  contributions: number
}

type AttributionPeriod = 'MTD' | '30D' | 'YTD'

const PERIODS: Array<{ key: AttributionPeriod; label: string }> = [
  { key: 'MTD', label: '本月' },
  { key: '30D', label: '近30日' },
  { key: 'YTD', label: '今年以来' },
]

function cutoffDateFor(endDate: string, period: AttributionPeriod): string {
  const [y, m, d] = endDate.split('-').map(Number)
  if (!y || !m || !d) return endDate
  if (period === 'YTD') return `${y}-01-01`
  if (period === 'MTD') return `${y}-${String(m).padStart(2, '0')}-01`
  const dt = new Date(Date.UTC(y, m - 1, d))
  dt.setUTCDate(dt.getUTCDate() - 30)
  return dt.toISOString().slice(0, 10)
}

function findBasePoint(series: AttributionSeriesPoint[], cutoff: string): AttributionSeriesPoint {
  // 选取不晚于截止日的最近快照；若账本起步晚于截止日，则回退到最早快照
  let candidate = series[0]
  for (const point of series) {
    if (point.date <= cutoff) candidate = point
    else break
  }
  return candidate
}

export function OverviewWealthAttribution({
  series,
  currentNetWorth,
}: {
  series: AttributionSeriesPoint[]
  currentNetWorth: number
}) {
  const [period, setPeriod] = useState<AttributionPeriod>('YTD')

  const model = useMemo(() => {
    if (series.length < 2) return null
    const latest = series[series.length - 1]
    const cutoff = cutoffDateFor(latest.date, period)
    const base = findBasePoint(series, cutoff)
    const endNetWorth = currentNetWorth
    const delta = endNetWorth - base.netWorth
    const deltaPct = base.netWorth > 0 ? delta / base.netWorth : null
    const netInflow = latest.contributions - base.contributions
    const investmentGain = delta - netInflow
    const absSum = Math.abs(netInflow) + Math.abs(investmentGain)
    const samePositive = netInflow >= 0 && investmentGain >= 0 && absSum > 0
    const sameNegative = netInflow <= 0 && investmentGain <= 0 && absSum > 0
    const inflowShare = absSum > 0 ? Math.abs(netInflow) / absSum : 0
    const gainShare = absSum > 0 ? Math.abs(investmentGain) / absSum : 0
    return {
      startDate: base.date,
      endDate: latest.date,
      startNetWorth: base.netWorth,
      endNetWorth,
      delta,
      deltaPct,
      netInflow,
      investmentGain,
      samePositive,
      sameNegative,
      inflowShare,
      gainShare,
      absSum,
    }
  }, [series, currentNetWorth, period])

  if (!model) return null

  const periodLabel = PERIODS.find((p) => p.key === period)?.label ?? ''
  const splitCaption = model.samePositive
    ? `净投入占 ${fmtPct(model.inflowShare)} · 投资与估值占 ${fmtPct(model.gainShare)}`
    : model.sameNegative
      ? `净流出与估值回撤同向影响`
      : model.netInflow > 0 && model.investmentGain < 0
        ? `净投入正在对冲同期估值回撤`
        : model.investmentGain > 0 && model.netInflow < 0
          ? `投资收益正在弥补同期净流出`
          : '区间内无显著资金与估值变化'

  return (
    <section className="overview-compact-panel overview-attribution-strip" aria-labelledby="overview-attribution-title">
      <div className="overview-attribution-head">
        <div className="overview-attribution-title-row">
          <h2 id="overview-attribution-title">周期财富变化归因</h2>
          <span className={cx('clo-tag num', model.delta >= 0 ? 'is-up' : 'is-down')} data-tone={model.delta >= 0 ? 'up' : 'down'}>
            {periodLabel}净变动 {fmtCNY(model.delta, { sign: true })}
            {model.deltaPct != null ? ` (${fmtPct(model.deltaPct, { sign: true })})` : ''}
          </span>
        </div>
        <div className="overview-curve-tabs" role="group" aria-label="财富归因周期">
          {PERIODS.map((item) => (
            <button
              key={item.key}
              type="button"
              aria-pressed={period === item.key}
              onClick={() => setPeriod(item.key)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <div className="overview-attribution-equation">
        <div className="overview-attr-box">
          <span>期初净资产（{fmtDate(model.startDate)}）</span>
          <strong className="num">{fmtCNY(model.startNetWorth)}</strong>
        </div>
        <i aria-hidden="true">+</i>
        <div className="overview-attr-box is-inflow">
          <span>同期净投入（攒出来的钱）</span>
          <strong className="num">{fmtCNY(model.netInflow, { sign: true })}</strong>
        </div>
        <i aria-hidden="true">+</i>
        <div className={cx('overview-attr-box', model.investmentGain >= 0 ? 'is-gain-up' : 'is-gain-down')}>
          <span>投资与估值变动（赚出来的钱）</span>
          <strong className={cx('num', model.investmentGain >= 0 ? 'text-up' : 'text-down')}>
            {fmtCNY(model.investmentGain, { sign: true })}
          </strong>
        </div>
        <i aria-hidden="true">=</i>
        <div className="overview-attr-box is-end">
          <span>当前净资产（{fmtDate(model.endDate)}）</span>
          <strong className="num">{fmtCNY(model.endNetWorth)}</strong>
        </div>
      </div>

      {model.absSum > 0 && (
        <div className="overview-attribution-bar-row">
          <span>增长动力拆分</span>
          <div className="overview-attribution-bar" aria-hidden="true">
            <i className="is-inflow" style={{ width: `${Math.round(model.inflowShare * 100)}%` }} />
            <i className={model.investmentGain >= 0 ? 'is-up' : 'is-down'} style={{ width: `${Math.round(model.gainShare * 100)}%` }} />
          </div>
          <span className="num overview-attribution-caption">{splitCaption}</span>
        </div>
      )}
    </section>
  )
}
