'use client'

import { useRef, useState } from 'react'
import Link from 'next/link'
import type { StrategyDayGroup, StrategyDayStatus } from '@/lib/engine/strategy-groups'
import { fmtCNY, toneOf } from '@/lib/format'
import { heatmapNotes } from '@/components/watch/return-heatmap'
import { GroupPerformanceViews } from '@/components/review/group-performance-views'

const labels: Record<StrategyDayStatus, string> = {
  market: '行情',
  nav: '官方净值',
  estimate: '盘中估算',
  simulated: '模拟行情',
  cash: '现金余额',
  manual: '手动估值',
  'waiting-nav': '待净值',
  missing: '行情未覆盖',
  'market-closed': '休市沿用前收',
  suspended: '未开盘/停牌',
  'next-session': '当日无持仓',
}

function dailyPct(value: number | null) {
  if (value == null) return '—'
  const pct = Number((value * 100).toFixed(2))
  return `${pct > 0 ? '+' : ''}${pct.toFixed(2)}%`
}

function dailyAmount(value: number | null) {
  return value == null ? '—' : fmtCNY(value, { sign: value !== 0 })
}

export function StrategyGroups({ date, groups, total, unallocatedPnl, requestedGroup, historical = false }: {
  date?: string
  groups: StrategyDayGroup[]
  total: number
  unallocatedPnl: number | null
  requestedGroup: string | null
  historical?: boolean
}) {
  const [choice, setChoice] = useState({ requestedGroup, selection: requestedGroup })
  if (choice.requestedGroup !== requestedGroup) setChoice({ requestedGroup, selection: requestedGroup })
  const selection = choice.requestedGroup === requestedGroup ? choice.selection : requestedGroup
  const panel = useRef<HTMLElement>(null)
  const selected = groups.find((group) => group.name === selection)
  const valueLabel = historical ? '当日市值' : '当前市值'

  function select(name: string) {
    setChoice({ requestedGroup, selection: selection === name ? null : name })
  }

  return (
    <section id="watch-groups" ref={panel} className="section-panel strategy-panel" aria-labelledby="strategy-heading">
      <GroupPerformanceViews
        heading={<>
          <h2 id="strategy-heading">分组当日表现</h2>
          {date && <p className="strategy-meta">{historical ? '所选日期' : '市场交易日'} <time dateTime={date} data-testid="strategy-trading-day">{date}</time></p>}
        </>}
        actions={<Link href="/positions?view=composition">查看组合配置</Link>}
        groups={groups}
        total={total}
        selected={selected?.name}
        onSelect={select}
        controlsId="strategy-day-detail"
      />

      {groups.length > 0 ? (
        <>
          {unallocatedPnl != null && Math.abs(unallocatedPnl) >= 0.01 && (
            <p className="strategy-meta">组合盈亏与分组贡献差额 <strong className="num">{fmtCNY(unallocatedPnl, { sign: true })}</strong></p>
          )}

          <div id="strategy-day-detail" hidden={!selected}>
            {selected && (
              <section className="strategy-detail" aria-labelledby="strategy-detail-heading">
                <header className="strategy-header">
                  <div>
                    <h3 id="strategy-detail-heading">{selected.name} · 当日表现</h3>
                    <p className="strategy-meta">{[date, heatmapNotes(selected)].filter(Boolean).join(' · ')}</p>
                  </div>
                  <div className="strategy-actions">
                    {!historical && selected.holdings.some(({ closed }) => !closed) && <>
                      <Link prefetch={false} href={`/review/groups?scope=${encodeURIComponent(`strategy:${selected.name}`)}${date ? `&month=${date.slice(0, 7)}` : ''}`}>分组复盘</Link>
                      <Link prefetch={false} href={`/positions/returns?scope=${encodeURIComponent(`strategy:${selected.name}`)}${date ? `&month=${date.slice(0, 7)}` : ''}#history-calendar`}>收益日历</Link>
                    </>}
                    <button type="button" onClick={() => {
                      setChoice({ requestedGroup, selection: null })
                      panel.current?.querySelector<HTMLButtonElement>('.strategy-summary-table button[aria-expanded="true"]')?.focus()
                    }}>收起</button>
                  </div>
                </header>
                <dl className="strategy-detail-metrics">
                  <div><dt>当日盈亏</dt><dd className={`num text-${toneOf(selected.pnl)}`}>{dailyAmount(selected.pnl)}</dd></div>
                  <div><dt>当日 TWR</dt><dd className={`num text-${toneOf(selected.pct)}`}>{dailyPct(selected.pct)}</dd></div>
                  <div><dt>{valueLabel}</dt><dd className="num">{fmtCNY(selected.value)}</dd></div>
                </dl>
                <div className="strategy-table-scroll">
                  <table className="strategy-table strategy-holdings" aria-label="当日持仓贡献">
                    <thead><tr><th scope="col">资产</th><th scope="col">{valueLabel}</th><th scope="col">盈亏贡献</th><th scope="col">成交调整收益率</th><th scope="col">估值状态</th></tr></thead>
                    <tbody>{selected.holdings.map((holding) => (
                      <tr key={holding.id}>
                        <th scope="row"><Link href={`/positions/${holding.id}`}>{holding.name}</Link><small>{holding.symbol}{holding.closed && ' · 已清仓'}</small></th>
                        <td className="num" data-label={valueLabel}>{fmtCNY(holding.value)}</td>
                        <td className={`num text-${toneOf(holding.pnl)}`} data-label="盈亏贡献">{dailyAmount(holding.pnl)}</td>
                        <td className={`num text-${toneOf(holding.pct)}`} data-label="成交调整收益率">{dailyPct(holding.pct)}</td>
                        <td data-label="估值状态">{labels[holding.status]}{holding.pendingPurchase && ' · 含待确认申购'}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
              </section>
            )}
          </div>
        </>
      ) : null}
    </section>
  )
}
