'use client'

import Link from 'next/link'
import { useMemo, useState } from 'react'
import { cx, fmtCNY, fmtPct } from '@/lib/format'
import { Tag } from '@/components/ui/ui'

export interface InsightHolding {
  assetId: string
  name: string
  symbol: string
  group: string
  value: number
  weight: number
  unrealized: number
  unrealizedPct: number | null
}

export interface InsightGroupDrift {
  name: string
  count: number
  value: number
  weight: number
  targetWeight: number | null
  drift: number | null
  rebalanceAmount: number | null
}

type InsightTab = 'none' | 'pnl' | 'drift' | 'exposure'

export function PositionInsights({
  holdings,
  groupDrifts,
}: {
  holdings: InsightHolding[]
  groupDrifts: InsightGroupDrift[]
}) {
  const [tab, setTab] = useState<InsightTab>('none')
  const [pnlMetric, setPnlMetric] = useState<'amount' | 'pct'>('amount')

  const pnlRanked = useMemo(() => {
    const withPnl = holdings.filter((h) => Math.abs(h.unrealized) > 0.005)
    const key = (h: InsightHolding) => (pnlMetric === 'amount' ? h.unrealized : (h.unrealizedPct ?? 0))
    const gainers = withPnl.filter((h) => key(h) > 0).sort((a, b) => key(b) - key(a)).slice(0, 5)
    const losers = withPnl.filter((h) => key(h) < 0).sort((a, b) => key(a) - key(b)).slice(0, 5)
    const maxGain = Math.max(...gainers.map((h) => Math.abs(key(h))), 1e-6)
    const maxLoss = Math.max(...losers.map((h) => Math.abs(key(h))), 1e-6)
    return {
      gainers,
      losers,
      maxGain,
      maxLoss,
      gainSum: gainers.reduce((s, h) => s + h.unrealized, 0),
      lossSum: losers.reduce((s, h) => s + h.unrealized, 0),
    }
  }, [holdings, pnlMetric])

  const driftRows = useMemo(
    () =>
      [...groupDrifts]
        .filter((g) => g.targetWeight != null)
        .sort((a, b) => Math.abs(b.drift ?? 0) - Math.abs(a.drift ?? 0)),
    [groupDrifts],
  )

  const exposureRows = useMemo(
    () => [...groupDrifts].sort((a, b) => b.value - a.value),
    [groupDrifts],
  )

  const toggle = (next: Exclude<InsightTab, 'none'>) => setTab((cur) => (cur === next ? 'none' : next))

  return (
    <section className="position-insights" aria-label="多维持仓洞察">
      <div className="position-insights-bar">
        <span className="position-insights-label">持仓洞察</span>
        <div className="position-insights-tabs" role="group" aria-label="切换持仓洞察视角">
          <button type="button" className="history-range-button" aria-pressed={tab === 'pnl'} onClick={() => toggle('pnl')}>
            盈亏贡献排行
          </button>
          <button type="button" className="history-range-button" aria-pressed={tab === 'drift'} onClick={() => toggle('drift')}>
            目标偏离再平衡
          </button>
          <button type="button" className="history-range-button" aria-pressed={tab === 'exposure'} onClick={() => toggle('exposure')}>
            同类风险穿透
          </button>
        </div>
        {tab !== 'none' && (
          <button type="button" className="position-insights-close" onClick={() => setTab('none')}>
            收起洞察
          </button>
        )}
      </div>

      {tab === 'pnl' && (
        <div className="position-insights-body">
          <div className="position-insights-subhead">
            <span>按未实现盈亏定位组合的核心收益来源与主要拖累标的</span>
            <div className="overview-curve-tabs" role="group" aria-label="盈亏排序维度">
              <button type="button" aria-pressed={pnlMetric === 'amount'} onClick={() => setPnlMetric('amount')}>盈亏金额</button>
              <button type="button" aria-pressed={pnlMetric === 'pct'} onClick={() => setPnlMetric('pct')}>收益率 %</button>
            </div>
          </div>
          <div className="position-pnl-grid">
            <div className="position-pnl-card">
              <header>
                <h3>正向盈利贡献 Top 5</h3>
                <span className="num text-up">合计 {fmtCNY(pnlRanked.gainSum, { sign: true })}</span>
              </header>
              {pnlRanked.gainers.length === 0 ? (
                <p className="position-insights-empty">当前暂无正向未实现盈亏标的</p>
              ) : (
                <ul className="position-pnl-bars">
                  {pnlRanked.gainers.map((item) => {
                    const ratio = Math.abs(pnlMetric === 'amount' ? item.unrealized : (item.unrealizedPct ?? 0)) / pnlRanked.maxGain
                    return (
                      <li key={item.assetId}>
                        <div className="position-pnl-row-head">
                          <Link href={`/positions/${item.assetId}`}>{item.name}</Link>
                          <span className="num text-up">
                            <b>{fmtCNY(item.unrealized, { sign: true })}</b>
                            {item.unrealizedPct != null && <small>{fmtPct(item.unrealizedPct, { sign: true })}</small>}
                          </span>
                        </div>
                        <div className="position-pnl-track"><i className="is-up" style={{ width: `${Math.max(4, Math.round(ratio * 100))}%` }} /></div>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>

            <div className="position-pnl-card">
              <header>
                <h3>负向拖累 Top 5</h3>
                <span className="num text-down">合计 {fmtCNY(pnlRanked.lossSum, { sign: true })}</span>
              </header>
              {pnlRanked.losers.length === 0 ? (
                <p className="position-insights-empty">当前暂无亏损拖累标的</p>
              ) : (
                <ul className="position-pnl-bars">
                  {pnlRanked.losers.map((item) => {
                    const ratio = Math.abs(pnlMetric === 'amount' ? item.unrealized : (item.unrealizedPct ?? 0)) / pnlRanked.maxLoss
                    return (
                      <li key={item.assetId}>
                        <div className="position-pnl-row-head">
                          <Link href={`/positions/${item.assetId}`}>{item.name}</Link>
                          <span className="num text-down">
                            <b>{fmtCNY(item.unrealized, { sign: true })}</b>
                            {item.unrealizedPct != null && <small>{fmtPct(item.unrealizedPct, { sign: true })}</small>}
                          </span>
                        </div>
                        <div className="position-pnl-track"><i className="is-down" style={{ width: `${Math.max(4, Math.round(ratio * 100))}%` }} /></div>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}

      {tab === 'drift' && (
        <div className="position-insights-body">
          {driftRows.length === 0 ? (
            <p className="position-insights-empty">
              尚未设定组合目标权重，前往 <Link href="/positions?view=composition" className="text-accent">结构分析</Link> 配置目标即可自动计算偏离与再平衡金额。
            </p>
          ) : (
            <div className="overview-holdings-scroll">
              <table className="overview-holdings-table">
                <thead>
                  <tr>
                    <th>策略分组</th>
                    <th className="text-right">当前市值</th>
                    <th className="text-right">当前占比</th>
                    <th className="text-right">目标占比</th>
                    <th className="text-right">偏离与再平衡参考</th>
                  </tr>
                </thead>
                <tbody>
                  {driftRows.map((row) => {
                    const diff = row.drift ?? 0
                    const amt = row.rebalanceAmount ?? 0
                    const tone = Math.abs(diff) < 0.02 ? 'down' : 'amber'
                    const actionText = Math.abs(diff) < 0.02
                      ? `接近目标 (${fmtPct(diff, { sign: true })})`
                      : diff > 0
                        ? `超配 ${fmtPct(diff, { sign: true })} · 参考减仓 ${fmtCNY(Math.abs(amt))}`
                        : `低配 ${fmtPct(diff, { sign: true })} · 参考加仓 ${fmtCNY(Math.abs(amt))}`
                    return (
                      <tr key={row.name}>
                        <td><strong>{row.name}</strong> <small className="num text-ink-faint">({row.count} 项)</small></td>
                        <td className="num text-right">{fmtCNY(row.value)}</td>
                        <td className="num text-right">{fmtPct(row.weight)}</td>
                        <td className="num text-right">{fmtPct(row.targetWeight)}</td>
                        <td className="text-right"><Tag tone={tone}>{actionText}</Tag></td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'exposure' && (
        <div className="position-insights-body">
          <div className="overview-holdings-scroll">
            <table className="overview-holdings-table">
              <thead>
                <tr>
                  <th>底层主题 / 策略分组</th>
                  <th className="text-right">包含标的</th>
                  <th className="text-right">合并市值</th>
                  <th className="text-right">真实集中度</th>
                  <th className="text-right">目标占比</th>
                </tr>
              </thead>
              <tbody>
                {exposureRows.map((row) => (
                  <tr key={row.name}>
                    <td>
                      <Link href={`/positions?group=${encodeURIComponent(row.name)}`} className="text-ink hover:text-accent">
                        {row.name}
                      </Link>
                    </td>
                    <td className="num text-right">{row.count} 只</td>
                    <td className="num text-right">{fmtCNY(row.value)}</td>
                    <td className="num text-right">
                      <span className="weight-bar-cell">
                        <span>{fmtPct(row.weight)}</span>
                        <i className="weight-bar-track" aria-hidden="true"><b style={{ width: `${Math.min(100, row.weight * 100)}%` }} /></i>
                      </span>
                    </td>
                    <td className="num text-right">{row.targetWeight != null ? fmtPct(row.targetWeight) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  )
}
