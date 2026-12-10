'use client'

import { useMemo, useState } from 'react'
import { cx, fmtCNY, fmtPct } from '@/lib/format'
import {
  runStressTest,
  STRESS_PRESETS,
  type StressHoldingInput,
  type StressShocks,
} from '@/lib/engine/stress-test'
import { Tag } from '@/components/ui/ui'

export function StressLabClient({
  holdings,
  liabilities,
  cashCny,
  defaultMonthlyExpense,
}: {
  holdings: StressHoldingInput[]
  liabilities: number
  cashCny: number
  defaultMonthlyExpense: number
}) {
  const [presetId, setPresetId] = useState(STRESS_PRESETS[0].id)
  const [shocks, setShocks] = useState<StressShocks>(STRESS_PRESETS[0].shocks)
  const [monthlyExpense, setMonthlyExpense] = useState(defaultMonthlyExpense > 0 ? defaultMonthlyExpense : 15_000)

  const activePreset = STRESS_PRESETS.find((p) => p.id === presetId) ?? null
  const result = useMemo(
    () => runStressTest({ holdings, liabilities, cashCny, monthlyExpense, shocks }),
    [holdings, liabilities, cashCny, monthlyExpense, shocks],
  )

  function selectPreset(id: string) {
    const found = STRESS_PRESETS.find((p) => p.id === id)
    if (!found) return
    setPresetId(id)
    setShocks(found.shocks)
  }

  function updateShock(key: keyof StressShocks, pctInt: number) {
    setPresetId('custom')
    setShocks((prev) => ({ ...prev, [key]: pctInt / 100 }))
  }

  const sliderFields: Array<{ key: keyof StressShocks; label: string; min: number; max: number }> = [
    { key: 'cnEquity', label: 'A 股权益', min: -60, max: 30 },
    { key: 'usEquity', label: '美股/海外权益', min: -60, max: 30 },
    { key: 'hkEquity', label: '港股/中概权益', min: -60, max: 30 },
    { key: 'gold', label: '黄金避险', min: -30, max: 40 },
    { key: 'realEstate', label: '不动产估值', min: -40, max: 20 },
    { key: 'fxUsd', label: '美元汇率 (USD/CNY)', min: -15, max: 20 },
  ]

  return (
    <div className="stress-workspace">
      {/* 历史危机剧本切换 */}
      <div className="stress-preset-grid" role="group" aria-label="选择历史黑天鹅剧本">
        {STRESS_PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            className={cx('stress-preset-card', presetId === p.id && 'is-active')}
            aria-pressed={presetId === p.id}
            onClick={() => selectPreset(p.id)}
          >
            <div className="stress-preset-top">
              <strong>{p.name}</strong>
              <span className="num">{p.period}</span>
            </div>
            <p>{p.description}</p>
          </button>
        ))}
      </div>

      {/* 冲击结果 KPI 条 */}
      <section className="instrument-kpi-strip parallel-kpi-strip" aria-label="极端情景冲击账单">
        <div className="instrument-kpi-cell is-hero">
          <span>可投资组合账面冲击</span>
          <strong className={cx('num', result.investableImpact >= 0 ? 'text-up' : 'text-down')}>
            {fmtCNY(result.investableImpact, { sign: true })}
          </strong>
          <small className={cx('num', result.investableImpact >= 0 ? 'text-up' : 'text-down')}>
            跌幅 {fmtPct(result.investableImpactPct, { sign: true })} · 冲击后 {fmtCNY(result.investableAfter)}
          </small>
        </div>
        <div className="instrument-kpi-cell">
          <span>家庭净资产冲击</span>
          <strong className={cx('num', result.netWorthImpact >= 0 ? 'text-up' : 'text-down')}>
            {fmtCNY(result.netWorthImpact, { sign: true })}
          </strong>
          <small className="num">冲击后 {fmtCNY(result.netWorthAfter)}</small>
        </div>
        <div className="instrument-kpi-cell">
          <span>现金安全垫可扛月数</span>
          <strong className="num text-accent">
            {result.cashRunwayMonths != null ? `${result.cashRunwayMonths} 个月` : '—'}
          </strong>
          <small className="num">现金 {fmtCNY(cashCny)} · 月支出 {fmtCNY(monthlyExpense)}</small>
        </div>
        <div className="instrument-kpi-cell">
          <span>危机后家庭负债率</span>
          <strong className="num">{fmtPct(result.debtRatioAfter)}</strong>
          <small className="num">当前负债 {fmtCNY(liabilities)}</small>
        </div>
      </section>

      <div className="stress-detail-grid">
        {/* 左侧：自定义冲击滑块 */}
        <section className="section-panel" aria-labelledby="stress-sliders-title">
          <header>
            <h2 id="stress-sliders-title">冲击参数微调</h2>
            <Tag tone={activePreset ? 'info' : 'accent'}>{activePreset ? activePreset.name : '自定义剧本'}</Tag>
          </header>
          <div className="stress-sliders">
            {sliderFields.map((f) => {
              const pctInt = Math.round(shocks[f.key] * 100)
              return (
                <label key={f.key} className="stress-slider-row">
                  <div>
                    <span>{f.label}</span>
                    <b className={cx('num', pctInt > 0 ? 'text-up' : pctInt < 0 ? 'text-down' : 'text-ink-faint')}>
                      {pctInt > 0 ? `+${pctInt}%` : `${pctInt}%`}
                    </b>
                  </div>
                  <input
                    type="range"
                    min={f.min}
                    max={f.max}
                    step={1}
                    value={pctInt}
                    onChange={(e) => updateShock(f.key, Number(e.target.value))}
                  />
                </label>
              )
            })}
            <label className="stress-slider-row">
              <div>
                <span>家庭月均刚性支出（生活费 + 月供）</span>
                <b className="num">{fmtCNY(monthlyExpense)} / 月</b>
              </div>
              <input
                type="range"
                min={3000}
                max={80000}
                step={1000}
                value={monthlyExpense}
                onChange={(e) => setMonthlyExpense(Number(e.target.value))}
              />
            </label>
          </div>
        </section>

        {/* 右侧：尾部亏损集中度 Top 5 */}
        <section className="section-panel" aria-labelledby="stress-risks-title">
          <header>
            <h2 id="stress-risks-title">尾部亏损来源 Top 5</h2>
            <span>识别极端行情下真正拖垮组合的核心敞口</span>
          </header>
          {result.topRisks.length === 0 ? (
            <p className="position-insights-empty">当前情景下没有产生负向亏损的持仓。</p>
          ) : (
            <div className="overview-holdings-scroll">
              <table className="overview-holdings-table">
                <thead>
                  <tr>
                    <th>标的 / 敞口分类</th>
                    <th className="text-right">冲击幅度</th>
                    <th className="text-right">预计亏损</th>
                    <th className="text-right">占总亏损</th>
                  </tr>
                </thead>
                <tbody>
                  {result.topRisks.map((item) => (
                    <tr key={item.assetId}>
                      <td>
                        <strong>{item.name}</strong>
                        <div className="num text-[12px] text-ink-faint">{item.symbol} · {item.bucket}</div>
                      </td>
                      <td className="num text-right text-down">{fmtPct(item.shockPct, { sign: true })}</td>
                      <td className="num text-right text-down">{fmtCNY(item.impactCny, { sign: true })}</td>
                      <td className="num text-right">{fmtPct(item.lossShare)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
