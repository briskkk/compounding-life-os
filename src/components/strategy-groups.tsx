'use client'

import { useState, type CSSProperties } from 'react'
import Link from 'next/link'
import type { StrategyDayGroup, StrategyDayStatus } from '@/lib/engine/strategy-groups'
import { fmtCNY, fmtPct, toneOf } from '@/lib/format'
import '@/app/watch/strategy-groups.css'

type Rectangle = { x: number; y: number; width: number; height: number }
type Tile = { group: StrategyDayGroup; rect: Rectangle }

function tileGroups(groups: StrategyDayGroup[], rect: Rectangle): Tile[] {
  if (groups.length === 0) return []
  if (groups.length === 1) return [{ group: groups[0], rect }]
  const total = groups.reduce((sum, group) => sum + group.value, 0)
  let split = 1
  let left = groups[0].value
  while (split < groups.length - 1 && left + groups[split].value / 2 < total / 2) {
    left += groups[split].value
    split += 1
  }
  const share = left / total
  const first = { ...rect }
  const second = { ...rect }
  if (rect.width >= rect.height) {
    first.width *= share
    second.x += first.width
    second.width -= first.width
  } else {
    first.height *= share
    second.y += first.height
    second.height -= first.height
  }
  return [...tileGroups(groups.slice(0, split), first), ...tileGroups(groups.slice(split), second)]
}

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

function groupNotes(group: StrategyDayGroup) {
  return [
    group.partial ? (group.pnl != null ? '部分覆盖' : '当日数据待补') : null,
    group.estimated ? '含盘中估算' : null,
    group.simulated ? '含模拟行情' : null,
  ].filter(Boolean).join(' · ')
}

function StrategyHeatmap({ groups, selected, onSelect }: {
  groups: StrategyDayGroup[]
  selected?: string
  onSelect: (name: string) => void
}) {
  const bounds = { x: 0, y: 0, width: 600, height: 336 }
  const tiles = tileGroups(groups.filter(({ value }) => value > 0), bounds)
  if (tiles.length === 0) return <p className="strategy-empty">当前没有正市值的组合</p>
  return (
    <>
      <div className="strategy-map" role="group" aria-label="组合热力图">
        {tiles.map(({ group, rect }) => {
          const { name, pct } = group
          const intensity = pct == null || pct === 0 ? 0 : Math.min(45, 12 + Math.abs(pct) / 0.05 * 33)
          const notes = groupNotes(group)
          const tile = {
            className: `strategy-tile is-${toneOf(pct)}`,
            style: {
              left: `${rect.x / bounds.width * 100}%`,
              top: `${rect.y / bounds.height * 100}%`,
              width: `${rect.width / bounds.width * 100}%`,
              height: `${rect.height / bounds.height * 100}%`,
              '--heat-strength': `${intensity}%`,
            } as CSSProperties,
            'aria-label': [name, `占比 ${fmtPct(group.weight)}`, `当日盈亏 ${dailyAmount(group.pnl)}`, `当日 TWR ${dailyPct(pct)}`, notes].filter(Boolean).join('，'),
            title: [name, fmtPct(group.weight), dailyAmount(group.pnl), dailyPct(pct), notes].filter(Boolean).join(' · '),
          }
          const content = (
            <span className="strategy-tile-body">
              <span className="strategy-tile-name">{name}</span>
              <span className="strategy-tile-return num">{dailyPct(pct)}</span>
              <span className="strategy-tile-extra num">{fmtPct(group.weight)}<span>{dailyAmount(group.pnl)}</span></span>
            </span>
          )
          return (
            <button key={name} type="button" {...tile} aria-expanded={selected === name} aria-controls="strategy-day-detail" onClick={() => onSelect(name)}>
              {content}
            </button>
          )
        })}
      </div>
      <div className="strategy-legend">
        <span>面积为持仓占比</span>
        <span className="strategy-color-scale"><i className="text-down" />亏损 <i className="text-up" />盈利 <i className="text-ink-faint" />持平或缺数据</span>
      </div>
    </>
  )
}

export function StrategyGroups({ date, groups, total, unallocatedPnl, requestedGroup }: {
  date?: string
  groups: StrategyDayGroup[]
  total: number
  unallocatedPnl: number | null
  requestedGroup: string | null
}) {
  const [choice, setChoice] = useState({ requestedGroup, selection: requestedGroup })
  if (choice.requestedGroup !== requestedGroup) setChoice({ requestedGroup, selection: requestedGroup })
  const selection = choice.requestedGroup === requestedGroup ? choice.selection : requestedGroup
  const [sort, setSort] = useState<'value' | 'descending' | 'ascending'>('value')
  const selected = groups.find((group) => group.name === selection)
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
          {date && <p className="strategy-meta">市场交易日 <time dateTime={date} data-testid="strategy-trading-day">{date}</time></p>}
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
              <StrategyHeatmap groups={groups} selected={selected?.name} onSelect={select} />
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
                      const notes = groupNotes(group)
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
                    <p className="strategy-meta">{[date, groupNotes(selected)].filter(Boolean).join(' · ')}</p>
                  </div>
                  <div className="strategy-actions">
                    {selected.holdings.some(({ closed }) => !closed) && <>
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
                  <div><dt>当前市值</dt><dd className="num">{fmtCNY(selected.value)}</dd></div>
                </dl>
                <div className="strategy-table-scroll">
                  <table className="strategy-table strategy-holdings" aria-label="当日持仓贡献">
                    <thead><tr><th scope="col">资产</th><th scope="col">当前市值</th><th scope="col">盈亏贡献</th><th scope="col">成交调整收益率</th><th scope="col">估值状态</th></tr></thead>
                    <tbody>{selected.holdings.map((holding) => (
                      <tr key={holding.id}>
                        <th scope="row"><Link href={`/positions/${holding.id}`}>{holding.name}</Link><small>{holding.symbol}{holding.closed && ' · 已清仓'}</small></th>
                        <td className="num" data-label="当前市值">{fmtCNY(holding.value)}</td>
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
