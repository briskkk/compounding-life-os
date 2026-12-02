'use client'

import { useState } from 'react'
import Link from 'next/link'
import type { StrategyDayGroup, StrategyDayStatus } from '@/lib/engine/strategy-groups'
import { fmtCNY, fmtPct, toneOf } from '@/lib/format'
import { ReturnHeatmap, heatmapNotes } from '@/components/return-heatmap'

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
  const [sort, setSort] = useState<'value' | 'descending' | 'ascending'>('value')
  const selected = groups.find((group) => group.name === selection)
  const valueLabel = historical ? '当日市值' : '当前市值'
  const ordered = sort === 'value' ? groups : [...groups].sort((a, b) => {
    if (a.pnl == null) return b.pnl == null ? 0 : 1
    if (b.pnl == null) return -1
    return sort === 'descending' ? b.pnl - a.pnl : a.pnl - b.pnl
  })

  function select(name: string) {
    setChoice({ requestedGroup, selection: selection === name ? null : name })
  }

  return (
    <section id="watch-groups" className="section-panel strategy-panel" aria-labelledby="strategy-heading">
      <header className="strategy-header">
        <div>
          <h2 id="strategy-heading">分组当日表现</h2>
          {date && <p className="strategy-meta">{historical ? '所选日期' : '市场交易日'} <time dateTime={date} data-testid="strategy-trading-day">{date}</time></p>}
        </div>
        <div className="strategy-actions">
          <Link href="/positions?view=composition">查看组合配置</Link>
        </div>
      </header>

      {groups.length > 0 ? (
        <>
          <div className="strategy-layout">
            <section className="strategy-chart" aria-labelledby="strategy-chart-heading">
              <div className="strategy-subhead">
                <h3 id="strategy-chart-heading">组合热力图</h3>
                <span className="num">{fmtCNY(total)}</span>
              </div>
              <ReturnHeatmap groups={groups} selected={selected?.name} onSelect={select} controlsId="strategy-day-detail" />
            </section>
            <section aria-labelledby="strategy-table-heading">
              <div className="strategy-subhead"><h3 id="strategy-table-heading">组合明细</h3></div>
              <div className="strategy-table-scroll">
                <table className="strategy-table" aria-labelledby="strategy-table-heading">
                  <thead>
                    <tr>
                      <th scope="col">组合</th>
                      <th scope="col" aria-sort={sort === 'value' ? 'descending' : 'none'}><button type="button" aria-label="按市值排序" onClick={() => setSort('value')}>市值{sort === 'value' && <span aria-hidden> ↓</span>}</button></th>
                      <th scope="col">占比</th>
                      <th scope="col" aria-sort={sort === 'value' ? 'none' : sort}><button type="button" aria-label="按当日盈亏排序" onClick={() => setSort(sort === 'descending' ? 'ascending' : 'descending')}>当日盈亏{sort !== 'value' && <span aria-hidden>{sort === 'descending' ? ' ↓' : ' ↑'}</span>}</button></th>
                      <th scope="col">TWR</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ordered.map((group) => {
                      const active = selected?.name === group.name
                      const notes = heatmapNotes(group)
                      return (
                        <tr key={group.name} data-selected={active} onClick={() => select(group.name)}>
                          <th scope="row">
                            <button type="button" aria-expanded={active} aria-controls="strategy-day-detail">{group.name}</button>
                            {notes && <small>{notes}</small>}
                          </th>
                          <td className="num" data-label="市值">{fmtCNY(group.value)}</td>
                          <td className="num" data-label="占比">{fmtPct(group.weight)}</td>
                          <td className={`num text-${toneOf(group.pnl)}`} data-label="当日盈亏">{dailyAmount(group.pnl)}</td>
                          <td className={`num text-${toneOf(group.pct)}`} data-label="TWR">{dailyPct(group.pct)}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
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
                      document.querySelector<HTMLButtonElement>('.strategy-table button[aria-expanded="true"]')?.focus()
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
                        <td data-label="估值状态">{labels[holding.status]}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
              </section>
            )}
          </div>
        </>
      ) : <p className="strategy-empty">暂无可分析的组合持仓</p>}
    </section>
  )
}
