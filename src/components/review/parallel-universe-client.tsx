'use client'

import { useState } from 'react'
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { C } from '@/lib/colors'
import { cx, fmtCNY, fmtDate, fmtPct } from '@/lib/format'

function fmtAxis(v: number): string {
  if (Math.abs(v) >= 10_000) return `¥${Math.round(v / 10_000)}万`
  return `¥${Math.round(v)}`
}
import type { ParallelUniverseResult } from '@/lib/engine/parallel-universe'
import { Empty, Tag } from '@/components/ui/ui'

export interface ParallelBenchmarkOption {
  symbol: string
  label: string
  result: ParallelUniverseResult
}

export function ParallelUniverseClient({
  options,
}: {
  options: ParallelBenchmarkOption[]
}) {
  const [selectedSymbol, setSelectedSymbol] = useState(options[0]?.symbol ?? '')
  const active = options.find((o) => o.symbol === selectedSymbol) ?? options[0] ?? null

  if (!active) {
    return (
      <section className="section-panel">
        <Empty>暂无足够的历史基准行情与账本快照重叠区间，刷新行情后再试。</Empty>
      </section>
    )
  }

  const r = active.result
  const beat = r.alphaAmount >= 0

  return (
    <div className="parallel-workspace">
      {/* 顶部基准选择器 */}
      <div className="parallel-selector-row">
        <span>选择对比平行宇宙（同日同金额外部投入全买该指数）</span>
        <div className="overview-curve-tabs" role="group" aria-label="选择平行宇宙基准">
          {options.map((opt) => (
            <button
              key={opt.symbol}
              type="button"
              aria-pressed={opt.symbol === active.symbol}
              onClick={() => setSelectedSymbol(opt.symbol)}
            >
              全买 {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* 核心 Alpha 结论带 */}
      <section className="instrument-kpi-strip parallel-kpi-strip" aria-label="平行宇宙对比结论">
        <div className="instrument-kpi-cell is-hero">
          <span>相对全买「{active.label}」的超额结果</span>
          <strong className={cx('num', beat ? 'text-up' : 'text-down')}>
            {fmtCNY(r.alphaAmount, { sign: true })}
          </strong>
          <small className={cx('num', beat ? 'text-up' : 'text-down')}>
            {beat ? '跑赢无脑定投' : '跑输无脑定投'} {r.alphaPct != null ? fmtPct(r.alphaPct, { sign: true }) : ''}
          </small>
        </div>
        <div className="instrument-kpi-cell">
          <span>你的真实可投资组合</span>
          <strong className="num">{fmtCNY(r.actualEnd)}</strong>
          <small className="num">同期收益 {fmtCNY(r.actualGain, { sign: true })}</small>
        </div>
        <div className="instrument-kpi-cell">
          <span>平行宇宙（全买 {active.label}）</span>
          <strong className="num">{fmtCNY(r.parallelEnd)}</strong>
          <small className="num">同期收益 {fmtCNY(r.parallelGain, { sign: true })}</small>
        </div>
        <div className="instrument-kpi-cell">
          <span>共同外部净投入</span>
          <strong className="num">{fmtCNY(r.netContribution, { sign: true })}</strong>
          <small className="num">{fmtDate(r.startDate)} — {fmtDate(r.endDate)}</small>
        </div>
      </section>

      {/* 双曲线对比图 */}
      <section className="section-panel" aria-labelledby="parallel-chart-title">
        <header>
          <h2 id="parallel-chart-title">真实组合 vs 平行宇宙净值轨迹</h2>
          <div className="parallel-legend">
            <span><i style={{ background: C.accent }} />你的真实组合</span>
            <span><i style={{ background: C.info }} />全买 {active.label}</span>
          </div>
        </header>
        <div className="flywheel-chart-wrap" role="img" aria-label="真实组合与平行宇宙历史净值对比曲线">
          <ResponsiveContainer width="100%" height={300}>
            <LineChart data={r.points} margin={{ top: 12, right: 16, left: 4, bottom: 0 }}>
              <CartesianGrid stroke={C.line} strokeDasharray="3 5" vertical={false} />
              <XAxis dataKey="date" tick={{ fill: C.inkFaint, fontSize: 12 }} tickLine={false} axisLine={false} minTickGap={70} />
              <YAxis width={62} tick={{ fill: C.inkFaint, fontSize: 12 }} tickLine={false} axisLine={false} tickFormatter={fmtAxis} />
              <Tooltip
                content={({ active: on, payload, label }) => {
                  if (!on || !payload?.length) return null
                  const pt = payload[0]?.payload as (typeof r.points)[number] | undefined
                  if (!pt) return null
                  return (
                    <div className="flywheel-tooltip">
                      <div className="num">{label}</div>
                      <div><span>你的真实组合</span><b className="num text-accent">{fmtCNY(pt.actual)}</b></div>
                      <div><span>全买 {active.label}</span><b className="num text-info">{fmtCNY(pt.parallel)}</b></div>
                      <div className="flywheel-tooltip-sep">
                        <span>当日差额</span>
                        <b className={cx('num', pt.diff >= 0 ? 'text-up' : 'text-down')}>{fmtCNY(pt.diff, { sign: true })}</b>
                      </div>
                    </div>
                  )
                }}
              />
              <Line type="monotone" dataKey="actual" name="真实组合" stroke={C.accent} strokeWidth={2.2} dot={false} isAnimationActive={false} />
              <Line type="monotone" dataKey="parallel" name={`全买 ${active.label}`} stroke={C.info} strokeWidth={1.75} strokeDasharray="5 4" dot={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
        <div className="parallel-footnote">
          <Tag tone="dim">同源现金流校验</Tag>
          <span>按每笔外部净投入同日以基准收盘价模拟申赎，不含缺失行情日。</span>
        </div>
      </section>
    </div>
  )
}
