'use client'

import { useId, useState, type ReactNode } from 'react'
import { symmetricMoneyTicks } from '@/lib/engine/axis-ticks'
import { fmtCNY, fmtPct, toneOf } from '@/lib/format'
import { ReturnHeatmap, heatmapNotes, signedAmount, signedPct, type ReturnHeatmapGroup } from '@/components/watch/return-heatmap'
import { TableScroll } from '@/components/ui/table-scroll'

type Display = 'heatmap' | 'bars'
type Sort = 'value' | 'descending' | 'ascending'

export function GroupPerformanceViews({
  heading,
  actions,
  groups,
  total,
  selected,
  onSelect,
  controlsId,
  period = 'day',
}: {
  heading: ReactNode
  actions?: ReactNode
  groups: ReturnHeatmapGroup[]
  total?: number
  selected?: string
  onSelect: (name: string) => void
  controlsId: string
  period?: 'day' | 'range'
}) {
  const [display, setDisplay] = useState<Display>('heatmap')
  const [sort, setSort] = useState<Sort>('value')
  const id = useId()
  const bars = display === 'bars'
  const byDay = period === 'day'
  const chartLabel = byDay ? '组合热力图' : '分组收益热力图'
  const amountLabel = byDay ? '当日盈亏' : '区间盈亏'
  const valueLabel = byDay ? '市值' : '比较市值'
  const pendingNote = byDay ? '当日数据待补' : '区间数据待补'
  const ordered = sort === 'value' ? groups : [...groups].sort((a, b) => {
    if (a.pnl == null) return b.pnl == null ? 0 : 1
    if (b.pnl == null) return -1
    return sort === 'descending' ? b.pnl - a.pnl : a.pnl - b.pnl
  })
  const ticks = bars ? symmetricMoneyTicks(groups.reduce((max, group) => Math.max(max, Math.abs(group.pnl ?? 0)), 0)) : []
  const limit = ticks.at(-1) ?? 0
  const hasGroups = groups.length > 0

  return (
    <div className="strategy-performance">
      <header className="strategy-header">
        <div>{heading}</div>
        <div className="strategy-actions">
          {hasGroups && (
            <div className="strategy-display-switch" role="group" aria-label="分组展示方式">
              <button type="button" aria-pressed={!bars} aria-controls={`${id}-view`} onClick={() => setDisplay('heatmap')}>热力图</button>
              <button type="button" aria-pressed={bars} aria-controls={`${id}-view`} onClick={() => setDisplay('bars')}>盈亏条形图</button>
            </div>
          )}
          {actions}
        </div>
      </header>

      {hasGroups ? (
        <div id={`${id}-view`} className={bars ? 'strategy-bars' : 'strategy-layout'}>
          {!bars && (
            <section className="strategy-chart" aria-labelledby={`${id}-heatmap`}>
              <div className="strategy-subhead">
                <h3 id={`${id}-heatmap`}>{chartLabel}</h3>
                {total != null && <span className="num">{fmtCNY(total)}</span>}
              </div>
              <ReturnHeatmap
                groups={groups}
                selected={selected}
                onSelect={onSelect}
                controlsId={controlsId}
                selectionMode={byDay ? 'disclosure' : 'filter'}
                label={chartLabel}
                areaLabel={byDay ? '面积为持仓占比' : '面积取组合期初、期末较大的市值'}
                amountLabel={amountLabel}
                pctLabel={byDay ? '当日 TWR' : '区间 TWR'}
                pendingNote={pendingNote}
                emptyLabel={byDay ? undefined : '本期暂无可绘制的组合仓位'}
              />
            </section>
          )}
          <section className="strategy-summary" aria-labelledby={`${id}-table`}>
            <div className="strategy-subhead">
              <h3 id={`${id}-table`}>组合明细</h3>
              {bars && total != null && <span className="num">{fmtCNY(total)}</span>}
            </div>
            <TableScroll label="组合明细表格区域" className="strategy-table-scroll strategy-summary-scroll">
              <table className="strategy-table strategy-summary-table" data-pnl-axis={limit > 0 || undefined} aria-labelledby={`${id}-table`}>
                <thead>
                  <tr>
                    <th scope="col">组合</th>
                    <th scope="col" data-strategy-sort aria-sort={sort === 'value' ? 'descending' : 'none'}>
                      <button type="button" aria-label={`按${valueLabel}排序`} title={byDay ? undefined : '取组合期初与期末市值的较大值'} onClick={() => setSort('value')}>
                        {valueLabel}{sort === 'value' && <span aria-hidden> ↓</span>}
                      </button>
                    </th>
                    <th scope="col">占比</th>
                    {bars && <th scope="col" className="strategy-pnl-graphic" aria-hidden="true" />}
                    <th scope="col" data-strategy-sort aria-sort={sort === 'value' ? 'none' : sort}>
                      <button type="button" aria-label={`按${amountLabel}排序`} onClick={() => setSort(sort === 'descending' ? 'ascending' : 'descending')}>
                        {amountLabel}{sort !== 'value' && <span aria-hidden>{sort === 'descending' ? ' ↓' : ' ↑'}</span>}
                      </button>
                    </th>
                    <th scope="col"><abbr title="时间加权收益率">TWR</abbr></th>
                  </tr>
                </thead>
                <tbody>
                  {ordered.map((group) => {
                    const active = selected === group.name
                    const notes = heatmapNotes(group, pendingNote)
                    const amount = group.pnl
                    const width = amount != null && limit > 0 ? Math.min(50, Math.abs(amount) / limit * 50) : 0
                    return (
                      <tr key={group.name} data-selected={active} onClick={() => onSelect(group.name)}>
                        <th scope="row">
                          <button type="button" aria-controls={controlsId} aria-expanded={byDay ? active : undefined} aria-pressed={byDay ? undefined : active}>{group.name}</button>
                          {notes && <small>{notes}</small>}
                        </th>
                        <td className="num" data-label={valueLabel}>{fmtCNY(group.value)}</td>
                        <td className="num" data-label="占比">{fmtPct(group.weight)}</td>
                        {bars && (
                          <td className="strategy-pnl-graphic" aria-hidden="true">
                            {limit > 0 && <div className="strategy-pnl-track">
                              {amount != null && width > 0 && <span className={`strategy-pnl-bar is-${amount > 0 ? 'up' : 'down'}`} style={{ width: `${width}%` }} />}
                            </div>}
                          </td>
                        )}
                        <td className={`num text-${toneOf(amount)}`} data-label={amountLabel}>{signedAmount(amount)}</td>
                        <td className={`num${bars ? '' : ` text-${toneOf(group.pct)}`}`} data-label="TWR">{signedPct(group.pct)}</td>
                      </tr>
                    )
                  })}
                </tbody>
                {ticks.length > 0 && (
                  <tfoot aria-hidden="true">
                    <tr>
                      <td colSpan={3} />
                      <td className="strategy-pnl-graphic">
                        <div className="strategy-pnl-axis">
                          <div className="strategy-pnl-ticks">
                            {ticks.map((tick, index) => (
                              <span key={tick} className="strategy-pnl-tick num" style={{ left: `${index / (ticks.length - 1) * 100}%` }}>
                                {signedAmount(tick).replace(/\.00$/, '')}
                              </span>
                            ))}
                          </div>
                        </div>
                      </td>
                      <td colSpan={2} />
                    </tr>
                  </tfoot>
                )}
              </table>
            </TableScroll>
          </section>
        </div>
      ) : <p className="strategy-empty">暂无可分析的组合持仓</p>}
    </div>
  )
}
