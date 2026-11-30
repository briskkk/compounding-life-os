'use client'

import { useState } from 'react'
import { updateAssetClassifications } from '@/lib/actions'
import { strategyName, UNASSIGNED_STRATEGY } from '@/lib/engine/strategy-allocation'

export interface ClassificationRow {
  id: string
  name: string
  symbol: string
  strategyGroup: string
}

function groupInput(value: string) {
  const name = strategyName(value)
  return name === UNASSIGNED_STRATEGY ? '' : name
}

export function AssetClassificationEditor({ rows, groupNames, canWrite }: { rows: ClassificationRow[]; groupNames: string[]; canWrite: boolean }) {
  const [query, setQuery] = useState('')
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [pending, setPending] = useState(false)
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null)
  const [savedIds, setSavedIds] = useState<string[]>([])
  const changes = rows.flatMap((row) => {
    const strategyGroup = groupInput(drafts[row.id] ?? row.strategyGroup)
    return strategyGroup !== groupInput(row.strategyGroup) ? [{ id: row.id, strategyGroup }] : []
  })
  const dirtyIds = new Set(changes.map(({ id }) => id))
  const groupSuggestions = [...new Set([...groupNames, ...Object.values(drafts)].map(groupInput).filter(Boolean))].sort()
  const search = query.trim().toLowerCase()
  const filtered = rows.filter((row) =>
    `${row.name} ${row.symbol} ${strategyName(row.strategyGroup)} ${strategyName(drafts[row.id])}`.toLowerCase().includes(search))

  function edit(id: string, value: string) {
    setDrafts((current) => ({ ...current, [id]: value }))
    setSavedIds((current) => current.filter((savedId) => savedId !== id))
    setStatus(null)
  }

  async function save() {
    if (changes.length === 0 || pending) return
    setPending(true)
    setStatus(null)
    try {
      const result = await updateAssetClassifications({ changes })
      if (!result.ok) {
        setStatus({ ok: false, text: result.error })
        return
      }
      const saved = result.data?.saved ?? []
      setDrafts({})
      setSavedIds(saved.map(({ id }) => id))
      setStatus({ ok: true, text: `已保存 ${saved.length} 项资产的组合分组` })
    } catch {
      setStatus({ ok: false, text: '保存失败，请重试' })
    } finally {
      setPending(false)
    }
  }

  return (
    <section className="mt-5 min-w-0 rounded-lg border border-line bg-panel" aria-label="资产分组管理">
      <div className="border-b border-line px-4 py-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-sm font-medium text-ink">管理分组</h3>
          <span className="text-xs text-ink-faint">当前持仓 {rows.length} 项</span>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索资产、代码或分组" aria-label="搜索待分类资产" className="w-full max-w-sm rounded border border-line bg-panel2 px-3 py-2 text-sm text-ink" />
          {changes.length > 0 && <span className="text-sm text-accent">待保存 {changes.length} 项资产</span>}
        </div>
        {status && <p role={status.ok ? 'status' : 'alert'} className={`mt-3 text-sm ${status.ok ? 'text-ink-dim' : 'text-down'}`}>{status.text}</p>}
      </div>
      <div className="grid grid-cols-2 gap-3 px-4 py-2 text-xs text-ink-faint"><span>资产</span><span>组合分组</span></div>
      {canWrite && <datalist id="strategy-group-names">{groupSuggestions.map((name) => <option key={name} value={name} />)}</datalist>}
      {filtered.map((row) => {
        const dirty = dirtyIds.has(row.id)
        return (
          <div key={row.id} data-asset-id={row.id} className={`grid grid-cols-2 items-center gap-3 border-t border-line px-4 py-2 text-sm ${dirty ? 'bg-accent/5' : ''}`}>
            <div className="min-w-0">
              <strong className="block break-words font-medium text-ink">{row.name}</strong>
              <span className="num text-xs text-ink-faint">{row.symbol}</span>
              {dirty && <span className="ml-2 text-xs text-accent">未保存：组合分组</span>}
              {!dirty && savedIds.includes(row.id) && <span className="ml-2 text-xs text-ink-dim">已保存：组合分组</span>}
            </div>
            {canWrite
              ? <input aria-label="组合分组" list="strategy-group-names" value={drafts[row.id] ?? groupInput(row.strategyGroup)} onChange={(event) => edit(row.id, event.target.value)} disabled={pending} maxLength={40} placeholder={UNASSIGNED_STRATEGY} className="w-full min-w-0 max-w-sm rounded border border-line bg-panel px-2 py-2 text-ink" />
              : <span className="break-words text-ink-dim">{strategyName(row.strategyGroup)}</span>}
          </div>
        )
      })}
      {filtered.length === 0 && <p className="px-4 py-4 text-sm text-ink-faint">{rows.length === 0 ? '当前没有可分组的持仓' : '没有匹配的资产'}</p>}
      {canWrite ? (
        <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 rounded-b-lg border-t border-line bg-panel px-4 py-3">
          <span className="text-sm text-ink-dim">{changes.length > 0 ? '保存包含当前筛选外的修改' : '当前没有未保存修改'}</span>
          <div className="flex gap-2">
            <button type="button" onClick={() => { setDrafts({}); setStatus(null) }} disabled={pending || changes.length === 0} className="rounded border border-line px-3 py-2 text-sm text-ink-dim disabled:opacity-50">撤销修改</button>
            <button type="button" onClick={save} disabled={pending || changes.length === 0} className="rounded bg-accent px-4 py-2 text-sm text-bg disabled:opacity-50">{pending ? '保存中…' : `保存全部修改（${changes.length}）`}</button>
          </div>
        </div>
      ) : <p className="border-t border-line px-4 py-3 text-sm text-ink-dim">只读成员可查看分组。</p>}
    </section>
  )
}
