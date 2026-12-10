'use client'

// CSV 导入：浏览器端解析预览 → 服务端校验入库
import { useRef, useState } from 'react'
import Papa from 'papaparse'
import { useNavigateAfterWrite } from '@/lib/write-navigation'
import { importTransactions } from '@/lib/actions'
import {
  applyCsvMapping,
  CSV_FIELDS,
  CSV_FIELD_LABEL,
  CSV_TEMPLATE,
  parseCsvRows,
  suggestCsvMapping,
  type CsvColumnMapping,
  type CsvRowResult,
} from '@/lib/csv'
import { TX_TYPE_LABEL } from '@/lib/labels'
import type { TxType } from '@/lib/engine/types'
import { FormMsg, btnCls, btnGhostCls } from '@/components/ui/fields'
import { cx, fmtCNY } from '@/lib/format'

const PREVIEW_PAGE_SIZE = 50

export function CsvImport({
  accounts,
  assets,
}: {
  accounts: { id: string; name: string }[]
  assets: { id: string; symbol: string; name: string; cls: string }[]
}) {
  const navigateAfterWrite = useNavigateAfterWrite()
  const fileRef = useRef<HTMLInputElement>(null)
  const [sourceRows, setSourceRows] = useState<Record<string, string>[]>([])
  const [rawRows, setRawRows] = useState<Record<string, string>[]>([])
  const [headers, setHeaders] = useState<string[]>([])
  const [mapping, setMapping] = useState<CsvColumnMapping>({})
  const [sourceName, setSourceName] = useState('')
  const [preview, setPreview] = useState<CsvRowResult[]>([])
  const [filterMode, setFilterMode] = useState<'all' | 'error' | 'ok'>('all')
  const [previewPage, setPreviewPage] = useState(1)
  const [dragging, setDragging] = useState(false)
  const [editingRow, setEditingRow] = useState<number | null>(null)
  const [excludedRows, setExcludedRows] = useState<Set<number>>(new Set())
  const [settle, setSettle] = useState(false)
  const [pending, setPending] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  function lookup() {
    return {
      accountByName: new Map(accounts.map((a) => [a.name, a.id])),
      assetBySymbol: new Map(assets.map((a) => [a.symbol.toUpperCase(), a.id])),
      assetInfoById: new Map(assets.map((a) => [a.id, a])),
    }
  }

  function onFile(file: File) {
    Papa.parse<Record<string, string>>(file, {
      header: true,
      skipEmptyLines: true,
      complete: (res) => {
        const rows = res.data
        const columns = res.meta.fields ?? Object.keys(rows[0] ?? {})
        const suggested = suggestCsvMapping(columns)
        const mapped = applyCsvMapping(rows, suggested)
        setSourceName(file.name)
        setSourceRows(rows)
        setHeaders(columns)
        setMapping(suggested)
        setRawRows(mapped)
        setPreview(parseCsvRows(mapped, lookup()))
        setFilterMode('all')
        setPreviewPage(1)
        setEditingRow(null)
        setExcludedRows(new Set())
        setMsg(null)
      },
      error: () => setMsg({ ok: false, text: 'CSV 解析失败，请检查文件格式' }),
    })
  }

  async function commit() {
    setPending(true)
    setMsg(null)
    const selectedRows = rawRows.filter((_, index) => preview[index]?.ok && !excludedRows.has(index + 1))
    const res = await importTransactions(selectedRows, settle, { sourceName, mapping })
    setPending(false)
    if (res.ok && res.data) {
      const d = res.data
      const flashText = d.duplicateBatch
        ? `该文件已导入，本次未重复写入（批次 ${d.batchId.slice(0, 8)}）`
        : `导入 ${d.imported} 条成功${d.duplicates > 0 ? `，跳过 ${d.duplicates} 条重复` : ''}${d.failed > 0 ? `，${d.failed} 条失败（行号：${d.errors.map((e) => e.row).join(', ')}）` : ''}；金额 ${fmtCNY(d.totalAmount)}，费用 ${fmtCNY(d.totalFees)}（批次 ${d.batchId.slice(0, 8)}）${res.warning ? `；${res.warning}` : ''}`
      setMsg({ ok: !d.duplicateBatch && d.failed === 0 && !res.warning, text: flashText })
      setPreview([])
      setRawRows([])
      setSourceRows([])
      setHeaders([])
      setMapping({})
      setSourceName('')
      setFilterMode('all')
      setPreviewPage(1)
      if (fileRef.current) fileRef.current.value = ''
      navigateAfterWrite({ message: flashText, tone: d.duplicateBatch || d.failed > 0 || res.warning ? 'warn' : 'ok' })
    } else if (!res.ok) {
      setMsg({ ok: false, text: res.error })
    }
  }

  function downloadTemplate() {
    const blob = new Blob(['\uFEFF' + CSV_TEMPLATE], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'family-wealth-template.csv'
    a.click()
    URL.revokeObjectURL(url)
  }

  const okCount = preview.filter((r) => r.ok).length
  const errorCount = preview.length - okCount
  const selectedCount = preview.filter((row) => row.ok && !excludedRows.has(row.row)).length
  const filteredPreview = filterMode === 'error'
    ? preview.filter((r) => !r.ok)
    : filterMode === 'ok'
      ? preview.filter((r) => r.ok)
      : preview
  const totalPreviewPages = Math.max(1, Math.ceil(filteredPreview.length / PREVIEW_PAGE_SIZE))
  const safePage = Math.min(previewPage, totalPreviewPages)
  const visiblePreview = filteredPreview.slice((safePage - 1) * PREVIEW_PAGE_SIZE, safePage * PREVIEW_PAGE_SIZE)

  function remap(next: CsvColumnMapping) {
    const mapped = applyCsvMapping(sourceRows, next)
    setMapping(next)
    setRawRows(mapped)
    setPreview(parseCsvRows(mapped, lookup()))
    setPreviewPage(1)
    setExcludedRows(new Set())
  }

  function updateCell(rowNumber: number, field: string, value: string) {
    const next = rawRows.map((row, index) => index === rowNumber - 1 ? { ...row, [field]: value } : row)
    setRawRows(next)
    setPreview(parseCsvRows(next, lookup()))
  }

  function previewSummary(r: CsvRowResult): string {
    if (!r.ok || !r.tx) return r.errors.join('；')
    const raw = rawRows[r.row - 1] ?? {}
    const typeLabel = TX_TYPE_LABEL[r.tx.type as TxType] ?? r.tx.type
    const parts = [
      raw.date || '',
      raw.account || '',
      raw.symbol ? raw.symbol.toUpperCase() : '',
      typeLabel,
      fmtCNY(Number(r.tx.amount)),
    ].filter(Boolean)
    return parts.join(' · ')
  }

  return (
    <div className="space-y-3">
      <div
        onDragOver={(e) => { e.preventDefault(); setDragging(true) }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault()
          setDragging(false)
          const f = e.dataTransfer.files?.[0]
          if (f) onFile(f)
        }}
        className={cx(
          'flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed px-4 py-3 transition-colors',
          dragging ? 'border-accent bg-accent/10' : 'border-line bg-panel2/30',
        )}
      >
        <div className="flex flex-wrap items-center gap-2">
          <label className={btnGhostCls + ' cursor-pointer'}>
            选择 CSV 文件
            <input
              ref={fileRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f) onFile(f)
              }}
            />
          </label>
          <span className="text-xs text-ink-faint">
            {sourceName ? `已载入：${sourceName}` : '或直接将 CSV 文件拖拽到此处'}
          </span>
        </div>
        <button type="button" onClick={downloadTemplate} className="text-xs text-ink-faint underline-offset-2 hover:text-ink hover:underline">
          下载模板
        </button>
      </div>

      {preview.length > 0 && (
        <>
          <details className="rounded-lg border border-line bg-panel2/40 px-4 py-3">
            <summary className="cursor-pointer text-[13px] text-ink">字段映射 <span className="ml-2 text-ink-faint">已自动识别，可手动调整</span></summary>
            <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {CSV_FIELDS.map((field) => <label key={field} className="grid grid-cols-[72px_minmax(0,1fr)] items-center gap-2 text-[12px] text-ink-faint"><span>{CSV_FIELD_LABEL[field]}</span><select value={mapping[field] ?? ''} onChange={(event) => remap({ ...mapping, [field]: event.target.value || undefined })} className="min-h-10 rounded-md border border-line bg-panel px-2 text-[13px] text-ink"><option value="">不导入</option>{headers.map((header) => <option key={header} value={header}>{header}</option>)}</select></label>)}
            </div>
          </details>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center gap-1 rounded-lg border border-line bg-panel2/40 p-1 text-[12px]" role="group" aria-label="预览筛选">
              {([
                ['all', `全部 (${preview.length})`],
                ['error', `仅看错误 (${errorCount})`],
                ['ok', `仅看有效 (${okCount})`],
              ] as const).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={filterMode === mode}
                  onClick={() => { setFilterMode(mode); setPreviewPage(1) }}
                  className={cx(
                    'rounded-md px-2.5 py-1 transition-colors',
                    filterMode === mode ? 'bg-accent text-bg font-medium' : 'text-ink-dim hover:text-ink',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            {totalPreviewPages > 1 && (
              <div className="flex items-center gap-2 text-[12px] text-ink-faint">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setPreviewPage((p) => Math.max(1, p - 1))}
                  className="rounded border border-line px-2 py-1 text-ink-dim hover:text-ink disabled:opacity-40"
                >
                  上一页
                </button>
                <span className="num">第 {safePage} / {totalPreviewPages} 页</span>
                <button
                  type="button"
                  disabled={safePage >= totalPreviewPages}
                  onClick={() => setPreviewPage((p) => Math.min(totalPreviewPages, p + 1))}
                  className="rounded border border-line px-2 py-1 text-ink-dim hover:text-ink disabled:opacity-40"
                >
                  下一页
                </button>
              </div>
            )}
          </div>

          <div className="max-h-72 overflow-auto rounded border border-line">
            <table className="w-full text-[13px]">
              <thead className="sticky top-0 bg-panel2">
                <tr className="text-left text-ink-faint">
                  <th className="px-2 py-1.5 font-normal">行</th>
                  <th className="px-2 py-1.5 font-normal">导入</th>
                  <th className="px-2 py-1.5 font-normal">状态</th>
                  <th className="px-2 py-1.5 font-normal">内容 / 错误</th>
                  <th className="px-2 py-1.5 text-right font-normal">处理</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line/60">
                {visiblePreview.map((r) => (
                  <tr key={r.row}>
                    <td className="num px-2 py-1.5 text-ink-faint">{r.row}</td>
                    <td className="px-2 py-1.5"><input type="checkbox" checked={r.ok && !excludedRows.has(r.row)} disabled={!r.ok} onChange={(event) => setExcludedRows((current) => { const next = new Set(current); if (event.target.checked) next.delete(r.row); else next.add(r.row); return next })} className="accent-[#79bfff]" /></td>
                    <td className="px-2 py-1.5">{r.ok ? <span className="text-info">✓</span> : <span className="text-amber">✗</span>}</td>
                    <td className="px-2 py-1.5 text-ink-dim">{previewSummary(r)}</td>
                    <td className="px-2 py-1.5 text-right"><button type="button" onClick={() => setEditingRow(editingRow === r.row ? null : r.row)} className="text-[12px] text-accent">{editingRow === r.row ? '收起' : '检查 / 修正'}</button></td>
                  </tr>
                ))}
                {visiblePreview.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-3 py-4 text-center text-xs text-ink-faint">当前筛选下无记录</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {editingRow != null && rawRows[editingRow - 1] && <div className="rounded-lg border border-accent/30 bg-accent/5 p-4"><div className="mb-3 flex items-center justify-between"><strong className="text-[14px] font-medium text-ink">修正第 {editingRow} 行</strong><span className="text-[12px] text-ink-faint">修改后立即重新校验</span></div><div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            <label className="text-[12px] text-ink-faint">日期<input type="date" value={rawRows[editingRow - 1].date ?? ''} onChange={(event) => updateCell(editingRow, 'date', event.target.value)} className="mt-1 min-h-10 w-full rounded-md border border-line bg-panel px-2 text-ink" /></label>
            <label className="text-[12px] text-ink-faint">账户<select value={rawRows[editingRow - 1].account ?? ''} onChange={(event) => updateCell(editingRow, 'account', event.target.value)} className="mt-1 min-h-10 w-full rounded-md border border-line bg-panel px-2 text-ink"><option value="">请选择</option>{accounts.map((account) => <option key={account.id} value={account.name}>{account.name}</option>)}</select></label>
            <label className="text-[12px] text-ink-faint">资产<select value={(rawRows[editingRow - 1].symbol ?? '').toUpperCase()} onChange={(event) => updateCell(editingRow, 'symbol', event.target.value)} className="mt-1 min-h-10 w-full rounded-md border border-line bg-panel px-2 text-ink"><option value="">请选择</option>{assets.map((asset) => <option key={asset.id} value={asset.symbol}>{asset.symbol} · {asset.name}</option>)}</select></label>
            <label className="text-[12px] text-ink-faint">类型<select value={rawRows[editingRow - 1].type ?? ''} onChange={(event) => updateCell(editingRow, 'type', event.target.value)} className="mt-1 min-h-10 w-full rounded-md border border-line bg-panel px-2 text-ink"><option value="">请选择</option>{['买入','卖出','分红','利息','费用','存入','取出','转入','转出','估值'].map((value) => <option key={value}>{value}</option>)}</select></label>
            {(['quantity','price','amount','fee'] as const).map((field) => <label key={field} className="text-[12px] text-ink-faint">{CSV_FIELD_LABEL[field]}<input type="number" step="any" value={rawRows[editingRow - 1][field] ?? ''} onChange={(event) => updateCell(editingRow, field, event.target.value)} className="mt-1 min-h-10 w-full rounded-md border border-line bg-panel px-2 text-ink" /></label>)}
          </div><div className="mt-3 text-[12px] text-ink-faint">{preview[editingRow - 1]?.ok ? '✓ 该行已通过校验' : preview[editingRow - 1]?.errors.join('；')}</div></div>}
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-ink-faint">
              共 {preview.length} 行，<span className="text-info">{okCount} 有效</span>，已选择 {selectedCount} 条
              {errorCount > 0 && <span className="text-amber">，{errorCount} 将被跳过</span>}
            </span>
            <button type="button" onClick={commit} disabled={pending || selectedCount === 0} className={btnCls}>
              {pending ? '导入中…' : `确认导入 ${selectedCount} 条`}
            </button>
          </div>
          <label className="flex items-center gap-2 text-xs text-ink-dim">
            <input type="checkbox" checked={settle} onChange={(e) => setSettle(e.target.checked)} className="accent-[#c8a24a]" />
            为买卖、分红、利息和费用行生成现金结算流水（CSV 已含现金行时请勿勾选）
          </label>
        </>
      )}

      <FormMsg msg={msg} />
      <p className="text-[12px] leading-relaxed text-ink-faint">
        支持拖拽上传、字段映射、错误筛选、全量分页与逐行修正。时间可选；A股默认10:00，明确时间保留，基金按15:00区分净值日。
      </p>
    </div>
  )
}
