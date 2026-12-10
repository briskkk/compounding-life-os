'use client'

import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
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
import type {
  CompoundingTrajectory,
  FreedomLevel,
  LedgerPace,
  WealthMilestone,
} from '@/lib/engine/compounding-flywheel'
import { Tag } from '@/components/ui/ui'

export function GoalFlywheel({
  ledgerPace,
  plannedMonthly,
  trajectory,
  levels,
  milestones,
}: {
  ledgerPace: LedgerPace
  plannedMonthly: number
  trajectory: CompoundingTrajectory
  levels: FreedomLevel[]
  milestones: WealthMilestone[]
}) {
  const paceDiff = ledgerPace.monthlyAverage - plannedMonthly
  const paceRatio = plannedMonthly > 0 ? ledgerPace.monthlyAverage / plannedMonthly : null

  return (
    <div className="flywheel-workspace">
      {/* 1. 复利拐点轨迹（本金 vs 复利收益） */}
      <section className="section-panel flywheel-chart-panel" aria-labelledby="flywheel-chart-title">
        <header>
          <div className="flywheel-head-left">
            <h2 id="flywheel-chart-title">复利飞轮轨迹（累计本金 vs 复利收益）</h2>
            {trajectory.crossoverYear != null ? (
              <Tag tone="accent">
                复利拐点：{trajectory.crossoverYear} 年（年预期收益将首次超过年计划投入）
              </Tag>
            ) : (
              <Tag tone="dim">持续投入积累复利底盘</Tag>
            )}
          </div>
          {ledgerPace.monthsCovered > 0 && (
            <div className="flywheel-pace-pill num">
              <span>近 {ledgerPace.monthsCovered} 月账本实投均值</span>
              <strong>{fmtCNY(ledgerPace.monthlyAverage)} / 月</strong>
              {paceRatio != null && (
                <small className={paceDiff >= 0 ? 'text-up' : 'text-amber'}>
                  {paceDiff >= 0 ? `快于计划 ${fmtPct(paceRatio - 1)}` : `低于计划 ${fmtPct(1 - paceRatio)}`}
                </small>
              )}
            </div>
          )}
        </header>

        <div className="flywheel-chart-wrap" role="img" aria-label="未来逐年本金与复利收益堆叠走势图">
          <ResponsiveContainer width="100%" height={240}>
            <AreaChart data={trajectory.points} margin={{ top: 12, right: 16, left: 4, bottom: 0 }}>
              <defs>
                <linearGradient id="fw-principal" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={C.info} stopOpacity={0.28} />
                  <stop offset="100%" stopColor={C.info} stopOpacity={0.04} />
                </linearGradient>
                <linearGradient id="fw-gain" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={C.accent} stopOpacity={0.38} />
                  <stop offset="100%" stopColor={C.accent} stopOpacity={0.06} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke={C.line} strokeDasharray="3 5" vertical={false} />
              <XAxis dataKey="label" tick={{ fill: C.inkFaint, fontSize: 12 }} tickLine={false} axisLine={false} />
              <YAxis width={60} tick={{ fill: C.inkFaint, fontSize: 12 }} tickLine={false} axisLine={false} tickFormatter={fmtAxis} />
              <Tooltip
                content={({ active, payload, label }) => {
                  if (!active || !payload?.length) return null
                  const row = payload[0]?.payload as (typeof trajectory.points)[number] | undefined
                  if (!row) return null
                  return (
                    <div className="flywheel-tooltip">
                      <div className="num">{label} 年预估</div>
                      <div><span>累计本金</span><b className="num">{fmtCNY(row.principal)}</b></div>
                      <div><span>复利收益</span><b className="num text-accent">{fmtCNY(row.compoundingGain)}</b></div>
                      <div><span>预计总资产</span><b className="num">{fmtCNY(row.total)}</b></div>
                      <div className="flywheel-tooltip-sep">
                        <span>当年预期收益 / 投入</span>
                        <b className="num">{fmtCNY(row.annualExpectedGain)} / {fmtCNY(row.annualContribution)}</b>
                      </div>
                    </div>
                  )
                }}
              />
              {trajectory.crossoverYear != null && (
                <ReferenceLine
                  x={String(trajectory.crossoverYear)}
                  stroke={C.accent}
                  strokeDasharray="4 4"
                  label={{ value: `拐点 ${trajectory.crossoverYear}`, fill: C.accent, fontSize: 12, position: 'insideTopRight' }}
                />
              )}
              <Area type="monotone" dataKey="principal" stackId="1" name="累计本金" stroke={C.info} fill="url(#fw-principal)" strokeWidth={1.6} isAnimationActive={false} />
              <Area type="monotone" dataKey="compoundingGain" stackId="1" name="复利收益" stroke={C.accent} fill="url(#fw-gain)" strokeWidth={2} isAnimationActive={false} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </section>

      {/* 2. 5 级财富自由台阶 */}
      <section className="section-panel flywheel-levels-panel" aria-labelledby="flywheel-levels-title">
        <header>
          <h2 id="flywheel-levels-title">五级财富自由台阶</h2>
          <span>把长期目标拆成可感知的阶段关卡</span>
        </header>
        <div className="flywheel-levels-grid">
          {levels.map((lv) => (
            <div key={lv.level} className={cx('flywheel-level-card', lv.achieved && 'is-achieved')}>
              <div className="flywheel-level-top">
                <span className="num">阶段 {lv.level}</span>
                {lv.achieved ? <Tag tone="down">已达成</Tag> : <Tag tone="dim">{lv.estimatedYear ? `预计 ${lv.estimatedYear} 年` : '持续积累'}</Tag>}
              </div>
              <strong>{lv.title}</strong>
              <small>{lv.subtitle}</small>
              <div className="flywheel-level-bar" aria-hidden="true">
                <i style={{ width: `${Math.round(lv.ratio * 100)}%` }} />
              </div>
              <div className="flywheel-level-foot num">
                <span>{fmtPct(lv.ratio)}</span>
                <b>{fmtCNY(lv.target)}</b>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* 3. 历史财富里程碑时间轴 */}
      {milestones.length > 0 && (
        <section className="section-panel flywheel-milestones-panel" aria-labelledby="flywheel-milestones-title">
          <header>
            <h2 id="flywheel-milestones-title">历史财富里程碑</h2>
            <span>由账本净资产快照自动追踪，直观感受复利加速</span>
          </header>
          <ol className="flywheel-milestone-track">
            {milestones.map((m) => (
              <li key={m.amount} className={cx('flywheel-milestone-node', m.reachedDate ? 'is-reached' : 'is-next')}>
                <span className="flywheel-milestone-dot" aria-hidden="true" />
                <strong className="num">{m.label}</strong>
                <span className="num">{m.reachedDate ? fmtDate(m.reachedDate) : '下一里程碑'}</span>
                {m.daysSincePrevious != null && (
                  <small className="num">较上一台阶耗时 {m.daysSincePrevious} 天</small>
                )}
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  )
}
