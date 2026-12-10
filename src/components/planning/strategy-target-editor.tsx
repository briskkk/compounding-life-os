'use client'

import Link from 'next/link'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { clearStrategyTargets, saveStrategyTargets } from '@/lib/actions'
import { useNavigateAfterWrite } from '@/lib/write-navigation'
import { UNASSIGNED_STRATEGY, type StrategyDriftRow } from '@/lib/engine/strategy-allocation'
import { fmtCNY, fmtPct } from '@/lib/format'
import { PageHeader, ReadOnlyNotice } from '@/components/ui/ui'
import { btnCls, btnGhostCls, FormMsg } from '@/components/ui/fields'
import styles from '@/app/allocation/allocation.module.css'

export interface StrategyAllocationRow extends StrategyDriftRow {
  color?: number
}

interface DraftRow {
  name: string
  weightPct: string
}

function draftTotal(rows: DraftRow[]) {
  return Math.round(rows.reduce((sum, row) => sum + Number(row.weightPct) * 10, 0)) / 10
}

function formatDrift(drift: number) {
  const points = Number((drift * 100).toFixed(1))
  return `${points > 0 ? '+' : ''}${points.toFixed(1)}`
}

export function StrategyTargetEditor({
  rows,
  configured,
  hasHoldings,
  tolerancePct,
  canWrite,
  children,
}: {
  rows: StrategyAllocationRow[]
  configured: boolean
  hasHoldings: boolean
  tolerancePct: string
  canWrite: boolean
  children: ReactNode
}) {
  const navigateAfterWrite = useNavigateAfterWrite()
  const [draft, setDraft] = useState<DraftRow[] | null>(null)
  const [tolerance, setTolerance] = useState(tolerancePct)
  const [newName, setNewName] = useState('')
  const [balanceGroup, setBalanceGroup] = useState('')
  const [pending, setPending] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const firstWeight = useRef<HTMLInputElement>(null)
  const editButton = useRef<HTMLButtonElement>(null)
  const editing = canWrite && draft !== null
  const total = draftTotal(draft ?? [])
  const difference = Number((100 - total).toFixed(1))
  const differenceLabel = `${difference > 0 ? '还差' : '超出'} ${Math.abs(difference).toFixed(1)} 个百分点`
  const eligibleRows = draft?.filter((row) => Number(row.weightPct) + difference >= -0.01) ?? []
  const selectedGroup = eligibleRows.some((row) => row.name === balanceGroup) ? balanceGroup : ''
  const savedByName = new Map(rows.map((row) => [row.name, row]))

  useEffect(() => {
    if (editing) firstWeight.current?.focus({ preventScroll: true })
  }, [editing])

  function toggleEdit() {
    if (editing) {
      setDraft(null)
      return
    }
    const next = rows.map((row) => ({
      name: row.name,
      weightPct: ((configured ? row.targetWeight : row.currentWeight) * 100).toFixed(1),
    }))
    if (!configured && hasHoldings && next[0]) {
      next[0].weightPct = (Number(next[0].weightPct) + 100 - draftTotal(next)).toFixed(1)
    }
    setTolerance(tolerancePct)
    setNewName('')
    setBalanceGroup('')
    setMsg(null)
    setDraft(next)
  }

  function updateWeight(name: string, weightPct: string) {
    setDraft((current) => current?.map((row) => row.name === name ? { ...row, weightPct } : row) ?? null)
    setMsg(null)
  }

  function addGroup() {
    if (!draft) return
    const name = newName.trim()
    if (!name || draft.some((row) => row.name === name)) {
      setMsg({ ok: false, text: '请输入未使用的分组名称' })
      return
    }
    setDraft([...draft, { name, weightPct: '0' }])
    setBalanceGroup(name)
    setNewName('')
    setMsg(null)
  }

  function removeGroup(name: string) {
    setDraft((current) => current?.filter((row) => row.name !== name) ?? null)
    if (balanceGroup === name) setBalanceGroup('')
    setMsg(null)
  }

  function balanceDifference() {
    const row = draft?.find((item) => item.name === selectedGroup)
    if (row && difference !== 0) updateWeight(row.name, (Number(row.weightPct) + difference).toFixed(1))
  }

  async function finishWrite(write: () => ReturnType<typeof saveStrategyTargets>, message: string) {
    setPending(true)
    setMsg(null)
    try {
      const result = await write()
      if (result.ok) {
        setDraft(null)
        navigateAfterWrite({ message })
        window.requestAnimationFrame(() => editButton.current?.focus({ preventScroll: true }))
      } else {
        setMsg({ ok: false, text: result.error })
      }
    } catch {
      setMsg({ ok: false, text: '未能保存变更，请重试' })
    } finally {
      setPending(false)
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draft || pending) return
    if (difference !== 0) {
      setMsg({ ok: false, text: `${differenceLabel}，将目标合计调到 100% 后即可保存` })
      return
    }
    void finishWrite(() => saveStrategyTargets({
      targets: draft.map((row) => ({
        name: row.name,
        targetWeight: Number(row.weightPct) / 100,
        tolerance: Number(tolerance) / 100,
      })),
    }), '自定义组合目标已保存')
  }

  return (
    <div className="page-shell">
      <PageHeader
        title="组合配置目标"
        right={(
          <div className={styles.actions}>
            <Link href="/positions?view=composition#manage-groups" className={btnGhostCls}>管理分组</Link>
            {canWrite && (
              <button
                ref={editButton}
                type="button"
                aria-controls="allocation-targets"
                aria-expanded={editing}
                className={editing ? btnGhostCls : btnCls}
                onClick={toggleEdit}
                disabled={pending}
              >
                {editing ? '取消编辑' : configured ? '编辑目标' : '设置目标'}
              </button>
            )}
          </div>
        )}
      />
      {children}
      {!canWrite && <ReadOnlyNotice what="可以查看偏离，但不能修改目标配置" />}
      <form onSubmit={save} id="allocation-targets" className={styles.details} aria-label="组合目标设置">
        <fieldset disabled={pending} className={styles.fields}>
          {editing && (
            <div className={styles.editSettings}>
              <label className={styles.inlineControl}>
                <span>统一容忍带</span>
                <input type="number" min="0" max="20" step="0.1" value={tolerance}
                  onChange={(event) => setTolerance(event.target.value)} aria-label="组合目标容忍带" />
                <span>个百分点</span>
              </label>
            </div>
          )}
          <table className={styles.table} aria-label="组合配置明细">
            <colgroup><col className={styles.groupColumn} /><col /><col /><col /></colgroup>
            <thead>
              <tr>
                <th scope="col">分组</th>
                <th scope="col">当前占比</th>
                <th scope="col">目标占比</th>
                <th scope="col">{editing ? '已保存偏离' : '偏离'} <small>（百分点）</small></th>
              </tr>
            </thead>
            <tbody>
              {(editing ? draft : rows).map(({ name }, index) => {
                const saved = savedByName.get(name)
                const showDrift = configured && saved
                const offTarget = showDrift && saved.status !== 'IN_RANGE'
                return (
                  <tr key={name}>
                    <th scope="row">
                      <div className={styles.group}>
                        <i className={styles.swatch} data-color={saved?.color} aria-hidden="true" />
                        <div><span>{name}</span><small className="num">{fmtCNY(saved?.currentAmount ?? 0)}</small></div>
                      </div>
                    </th>
                    <td className="num">{fmtPct(saved?.currentWeight ?? 0)}</td>
                    <td>
                      {editing ? (
                        <div className={styles.weightField}>
                          <label className={styles.inlineControl}>
                            <input
                              ref={index === 0 ? firstWeight : undefined}
                              type="number" min="0" max="100" step="0.1"
                              value={draft[index].weightPct}
                              onChange={(event) => updateWeight(name, event.target.value)}
                              aria-label={`${name}目标权重`}
                            />
                            <span aria-hidden="true">%</span>
                          </label>
                          {name !== UNASSIGNED_STRATEGY && !saved?.currentWeight && (
                            <button type="button" onClick={() => removeGroup(name)} aria-label={`移除${name}目标`} className={styles.remove}>移除</button>
                          )}
                        </div>
                      ) : <span className="num">{configured ? fmtPct(saved?.targetWeight ?? 0) : '—'}</span>}
                    </td>
                    <td data-alert={Boolean(offTarget)}>
                      <span className="num">{showDrift ? formatDrift(saved.driftWeight) : '—'}</span>
                      {offTarget && <small className={styles.driftNote}>{saved.status === 'OVER' ? '高于范围' : '低于范围'}</small>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {editing && (
            <div className={styles.editorFooter}>
              <div className={styles.addGroup}>
                <input
                  value={newName}
                  onChange={(event) => setNewName(event.target.value)}
                  onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); addGroup() } }}
                  maxLength={40}
                  placeholder="输入分组名称"
                  aria-label="新组合分组名称"
                />
                <button type="button" onClick={addGroup} className={btnGhostCls}>新增分组</button>
              </div>
              {difference !== 0 && eligibleRows.length > 0 && (
                <div className={styles.balance}>
                  <select value={selectedGroup} onChange={(event) => setBalanceGroup(event.target.value)} aria-label="差额调整分组">
                    <option value="">选择分组</option>
                    {eligibleRows.map((row) => <option key={row.name} value={row.name}>{row.name}</option>)}
                  </select>
                  <button type="button" onClick={balanceDifference} disabled={!selectedGroup} className={btnGhostCls}>
                    {difference > 0 ? '补足所选分组' : '从所选分组扣除'}
                  </button>
                </div>
              )}
              {configured && (
                <button type="button" onClick={() => void finishWrite(clearStrategyTargets, '自定义组合目标已清除')} className={styles.clear}>
                  清除组合目标
                </button>
              )}
            </div>
          )}
          {editing && (
            <div className={styles.saveBar}>
              <FormMsg msg={msg} />
              <div className={styles.saveRow}>
                <p role="status">合计 <strong className="num">{total.toFixed(1)}%</strong>
                  {difference !== 0 && <span className={styles.difference}>{differenceLabel}</span>}
                </p>
                <button type="submit" className={btnCls}>{pending ? '保存中…' : '保存目标'}</button>
              </div>
            </div>
          )}
        </fieldset>
      </form>
      <p className={styles.scopeNote}>在途申购随所属组，赎回在途归未分组。历史收益随分组重算。</p>
    </div>
  )
}
