import Link from 'next/link'
import { useRef, useState } from 'react'
import type { ReviewContribution as AssetContribution } from '@/lib/engine/review'
import type { ReviewGroupHeatmapTile } from '@/lib/engine/review-groups'
import { strategyName } from '@/lib/engine/strategy-allocation'
import { fmtCNY, fmtPct, toneOf } from '@/lib/format'
import { GroupPerformanceViews } from './group-performance-views'
import { TableScroll } from '@/components/ui/table-scroll'

function valuationNote(row: AssetContribution) {
  if (row.valuationStatus === 'PARTIAL') return '部分覆盖'
  if (row.valuationStatus === 'LIVE') return '盘中估算'
  if (row.valuationStatus === 'NO_UPDATE' && row.cls !== 'CASH') return '无新估值'
  if (row.hasReturnObservation) return null
  if (row.valuationStatus === 'CLOSED') return '休市'
  if (row.valuationStatus === 'FLOW_ONLY') return '仅资金流'
  return '暂无收益观察'
}

const ASSET_CONTRIBUTIONS_ID = 'review-asset-contributions'

export function ReviewContribution({ groupHeatmap, assets, strategyByAsset }: {
  groupHeatmap: ReviewGroupHeatmapTile[]
  assets: AssetContribution[]
  strategyByAsset: ReadonlyMap<string, string>
}) {
  const [selection, setSelection] = useState('')
  const details = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const rows = assets.map((asset) => ({ asset, group: strategyName(strategyByAsset.get(asset.key)) }))
  const groups = [...new Set(rows.map(({ group }) => group))].sort((a, b) => a.localeCompare(b, 'zh-CN'))
  const selected = groups.includes(selection) ? selection : ''
  const shown = rows.filter(({ group }) => !selected || group === selected)
  shown.sort((a, b) => (b.asset.hasReturnObservation ? Math.abs(b.asset.amount) : -1)
    - (a.asset.hasReturnObservation ? Math.abs(a.asset.amount) : -1))

  function selectTile(name: string) {
    if (name === selected) {
      setSelection('')
      return
    }
    setSelection(name)
    heading.current?.focus({ preventScroll: true })
    details.current?.scrollIntoView({ block: 'start' })
  }

  return (
    <>
      <GroupPerformanceViews
        heading={<h2>分组收益</h2>}
        groups={groupHeatmap}
        selected={selected || undefined}
        onSelect={selectTile}
        controlsId={ASSET_CONTRIBUTIONS_ID}
        period="range"
      />
      <section id={ASSET_CONTRIBUTIONS_ID} ref={details} aria-labelledby="review-asset-contributions-heading" className="strategy-detail min-w-0 scroll-mt-52">
        <header className="strategy-header">
          <h3 id="review-asset-contributions-heading" ref={heading} tabIndex={-1}>标的贡献</h3>
          {groups.length > 0 && (
            <label className="flex min-w-0 items-center gap-2 text-xs text-ink-dim">
              组合
              <select
                aria-label="按组合筛选标的"
                className="min-h-9 min-w-0 max-w-[14rem] rounded-md border border-line bg-panel px-2 text-ink"
                value={selected}
                onChange={(event) => setSelection(event.target.value)}
              >
                <option value="">全部组合</option>
                {groups.map((group) => <option key={group} value={group}>{group}</option>)}
              </select>
            </label>
          )}
        </header>
        {shown.length > 0 ? (
          <TableScroll label="标的贡献明细" className="strategy-table-scroll">
            <table className="strategy-table strategy-holdings">
              <caption className="sr-only">区间标的贡献</caption>
              <thead><tr><th scope="col">标的</th><th scope="col">盈亏贡献</th><th scope="col">标的 TWR</th></tr></thead>
              <tbody>
                {shown.map(({ asset, group }) => {
                  const amount = asset.hasReturnObservation ? asset.amount : null
                  const status = valuationNote(asset)
                  return (
                    <tr key={asset.key}>
                      <th scope="row">
                        <Link href={`/positions/${asset.key}`} prefetch={false}>{asset.name}</Link>
                        <small>{selected ? asset.code : `${asset.code} · ${group}`}</small>
                        {status && <small>{status}</small>}
                      </th>
                      <td className={`num text-${toneOf(amount)}`} data-label="盈亏贡献">{amount == null ? '—' : fmtCNY(amount, { sign: amount !== 0 })}</td>
                      <td className={`num text-${toneOf(asset.returnPct)}`} data-label="标的 TWR">{fmtPct(asset.returnPct, { sign: true })}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </TableScroll>
        ) : <p className="strategy-empty">本期暂无标的归因</p>}
      </section>
    </>
  )
}
