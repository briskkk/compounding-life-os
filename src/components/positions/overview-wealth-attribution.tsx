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
      inflowShare,
      gainShare,
      absSum,
    }
  }, [series, currentNetWorth, period])

  if (!model) return null

  const periodLabel = PERIODS.find((p) => p.key === period)?.label ?? ''

  return (
    <div className="overview-attribution-ribbon" aria-label="周期财富变化归因">
      <div className="overview-attribution-inline">
        <div className="overview-attribution-summary">
          <span className="overview-attribution-kicker">{periodLabel}净资产变动</span>
          <strong className={cx('num', model.delta >= 0 ? 'text-up' : 'text-down')}>
            {fmtCNY(model.delta, { sign: true })}
            {model.deltaPct != null ? ` (${fmtPct(model.deltaPct, { sign: true })})` : ''}
          </strong>
        </div>

        <div className="overview-attribution-flow num" title={`起止日期：${fmtDate(model.startDate)} 至 ${fmtDate(model.endDate)}`}>
          <span><small>期初</small> {fmtCNY(model.startNetWorth)}</span>
          <i>+</i>
          <span><small>净投入</small> <b className="text-info">{fmtCNY(model.netInflow, { sign: true })}</b></span>
          <i>+</i>
          <span><small>投资收益</small> <b className={model.investmentGain >= 0 ? 'text-up' : 'text-down'}>{fmtCNY(model.investmentGain, { sign: true })}</b></span>
          <i>=</i>
          <span><small>当前</small> <b>{fmtCNY(model.endNetWorth)}</b></span>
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

      {model.absSum > 0 && (
        <div className="overview-attribution-edge-bar" aria-hidden="true">
          <i className="is-inflow" style={{ width: `${Math.round(model.inflowShare * 100)}%` }} />
          <i className={model.investmentGain >= 0 ? 'is-up' : 'is-down'} style={{ width: `${Math.round(model.gainShare * 100)}%` }} />
        </div>
      )}
    </div>
  )
}
