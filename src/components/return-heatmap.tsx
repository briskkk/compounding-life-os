'use client'

import type { CSSProperties } from 'react'
import { fmtCNY, fmtPct, toneOf } from '@/lib/format'
import '@/app/watch/strategy-groups.css'

export interface ReturnHeatmapGroup {
  name: string
  value: number
  weight: number
  pnl: number | null
  pct: number | null
  partial?: boolean
  estimated?: boolean
  simulated?: boolean
}

type Rectangle = { x: number; y: number; width: number; height: number }
type Tile<T extends { value: number }> = { group: T; rect: Rectangle }

/** 与看盘组合热力图相同的面积分割：按市值递归对半切开。 */
export function tileGroups<T extends { value: number }>(groups: T[], rect: Rectangle): Tile<T>[] {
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

export function signedPct(value: number | null) {
  if (value == null) return '—'
  const pct = Number((value * 100).toFixed(2))
  const sign = pct > 0 ? '+' : pct < 0 ? '−' : ''
  return `${sign}${Math.abs(pct).toFixed(2)}%`
}

export function signedAmount(value: number | null) {
  return value == null ? '—' : fmtCNY(value, { sign: value !== 0 }).replace(/^-/, '−')
}

export function heatmapNotes(group: Pick<ReturnHeatmapGroup, 'partial' | 'pnl' | 'estimated' | 'simulated'>, pendingNote = '当日数据待补') {
  return [
    group.partial ? (group.pnl != null ? '部分覆盖' : pendingNote) : null,
    group.estimated ? '含盘中估算' : null,
    group.simulated ? '含模拟行情' : null,
  ].filter(Boolean).join(' · ')
}

export function ReturnHeatmap({
  groups,
  selected,
  onSelect,
  controlsId,
  selectionMode = 'disclosure',
  label = '组合热力图',
  areaLabel = '面积为持仓占比',
  amountLabel = '当日盈亏',
  pctLabel = '当日 TWR',
  pendingNote = '当日数据待补',
  emptyLabel = '当前没有正市值的组合',
}: {
  groups: ReturnHeatmapGroup[]
  selected?: string
  onSelect?: (name: string) => void
  controlsId?: string
  selectionMode?: 'disclosure' | 'filter'
  label?: string
  areaLabel?: string
  amountLabel?: string
  pctLabel?: string
  pendingNote?: string
  emptyLabel?: string
}) {
  const bounds = { x: 0, y: 0, width: 600, height: 336 }
  const tiles = tileGroups(groups.filter(({ value }) => value > 0), bounds)
  if (tiles.length === 0) return <p className="strategy-empty">{emptyLabel}</p>
  return (
    <>
      <div className="strategy-map" role="group" aria-label={label}>
        {tiles.map(({ group, rect }) => {
          const { name, pct } = group
          // 显示为 0.00% 的极小浮点尾差按平盘处理，避免现金等平盘分组误染盈利红底
          const displayPct = pct != null && Math.abs(pct) < 0.00005 ? 0 : pct
          const intensity = displayPct == null || displayPct === 0 ? 0 : Math.min(45, 12 + Math.abs(displayPct) / 0.05 * 33)
          const notes = heatmapNotes(group, pendingNote)
          const rate = signedPct(displayPct)
          const amount = signedAmount(group.pnl)
          const tile = {
            className: `strategy-tile is-${toneOf(displayPct)}`,
            style: {
              left: `${rect.x / bounds.width * 100}%`,
              top: `${rect.y / bounds.height * 100}%`,
              width: `${rect.width / bounds.width * 100}%`,
              height: `${rect.height / bounds.height * 100}%`,
              '--heat-strength': `${intensity}%`,
            } as CSSProperties,
            'aria-label': [name, `占比 ${fmtPct(group.weight)}`, `${amountLabel} ${amount}`, `${pctLabel} ${rate}`, notes].filter(Boolean).join('，'),
            title: [name, fmtPct(group.weight), amount, rate, notes].filter(Boolean).join(' · '),
          }
          const content = (
            <span className="strategy-tile-body">
              <span className="strategy-tile-name">{name}</span>
              <span className="strategy-tile-return">
                {pct == null ? rate : <>{rate.slice(0, -1)}<span className="strategy-tile-unit">%</span></>}
              </span>
              <span className="strategy-tile-extra">{fmtPct(group.weight)}<span>{amount}</span></span>
            </span>
          )
          if (!onSelect) {
            return <div key={name} {...tile}>{content}</div>
          }
          return (
            <button
              key={name}
              type="button"
              {...tile}
              aria-expanded={selectionMode === 'disclosure' ? selected === name : undefined}
              aria-pressed={selectionMode === 'filter' ? selected === name : undefined}
              aria-controls={controlsId}
              onClick={() => onSelect(name)}
            >
              {content}
            </button>
          )
        })}
      </div>
      <div className="strategy-legend">
        <span>{areaLabel}</span>
        <span className="strategy-color-scale"><i className="text-down" />亏损 <i className="text-up" />盈利 <i className="text-ink-faint" />持平或缺数据</span>
      </div>
    </>
  )
}
