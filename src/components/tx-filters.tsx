'use client'

// 流水筛选器：选中即提交；仍是标准 GET form，无 JS 时「筛选」按钮兜底
import Link from 'next/link'

const SELECT_CLS = 'min-h-11 rounded-lg border border-line bg-panel2 px-3 text-[14px] text-ink-dim outline-none transition-colors focus:border-accent'

export function TxFilters({
  accounts,
  types,
  account,
  type,
  q = '',
  from = '',
  to = '',
  showHistory,
  hiddenHistoryCount,
  pageSize,
  batch,
  date,
}: {
  accounts: { id: string; name: string }[]
  types: [string, string][]
  account: string
  type: string
  q?: string
  from?: string
  to?: string
  showHistory: boolean
  hiddenHistoryCount: number
  pageSize: number
  batch: string
  date: string
}) {
  const historyParams = new URLSearchParams()
  if (account) historyParams.set('account', account)
  if (type && type !== 'REVERSAL') historyParams.set('type', type)
  if (q) historyParams.set('q', q)
  if (from) historyParams.set('from', from)
  if (to) historyParams.set('to', to)
  if (batch) historyParams.set('batch', batch)
  if (date) historyParams.set('date', date)
  if (pageSize !== 50) historyParams.set('size', String(pageSize))
  if (!showHistory) historyParams.set('history', 'all')
  const historyQuery = historyParams.toString()
  const historyHref = historyQuery ? `/transactions?${historyQuery}` : '/transactions'

  const exportParams = new URLSearchParams()
  if (account) exportParams.set('account', account)
  if (type) exportParams.set('type', type)
  if (q) exportParams.set('q', q)
  if (from) exportParams.set('from', from)
  if (to) exportParams.set('to', to)
  if (batch) exportParams.set('batch', batch)
  if (date) exportParams.set('date', date)
  const exportQuery = exportParams.toString()
  const exportHref = exportQuery ? `/api/export/transactions?${exportQuery}` : '/api/export/transactions'
  const hasFilters = Boolean(account || type || q || from || to || date)

  return (
    <form className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3" method="GET">
      {showHistory && <input type="hidden" name="history" value="all" />}
      {batch && <input type="hidden" name="batch" value={batch} />}
      {date && <input type="hidden" name="date" value={date} />}
      {date && (
        <span className="inline-flex min-h-11 items-center rounded-lg border border-accent/40 bg-accent/5 px-3 text-[13px] text-accent">
          {date} 当日
        </span>
      )}
      <input
        type="search"
        name="q"
        defaultValue={q}
        placeholder="搜标的 / 代码 / 备注…"
        aria-label="搜索标的、代码或备注"
        className={`${SELECT_CLS} w-44 text-ink placeholder:text-ink-faint`}
      />
      <select
        name="account"
        defaultValue={account}
        aria-label="按账户筛选"
        className={SELECT_CLS}
        onChange={(e) => e.currentTarget.form?.requestSubmit()}
      >
        <option value="">全部账户</option>
        {accounts.map((a) => (
          <option key={a.id} value={a.id}>{a.name}</option>
        ))}
      </select>
      <select
        name="type"
        defaultValue={type}
        aria-label="按类型筛选"
        className={SELECT_CLS}
        onChange={(e) => e.currentTarget.form?.requestSubmit()}
      >
        <option value="">全部类型</option>
        {types.map(([value, label]) => (
          <option key={value} value={value}>{label}</option>
        ))}
      </select>
      {!date && (
        <div className="inline-flex items-center gap-1.5">
          <input
            type="date"
            name="from"
            defaultValue={from}
            aria-label="开始日期"
            title="开始日期"
            className={`${SELECT_CLS} w-36 text-[13px]`}
            onChange={(e) => e.currentTarget.form?.requestSubmit()}
          />
          <span className="text-[12px] text-ink-faint">至</span>
          <input
            type="date"
            name="to"
            defaultValue={to}
            aria-label="结束日期"
            title="结束日期"
            className={`${SELECT_CLS} w-36 text-[13px]`}
            onChange={(e) => e.currentTarget.form?.requestSubmit()}
          />
        </div>
      )}
      <select
        name="size"
        defaultValue={pageSize}
        aria-label="每页流水条数"
        className={SELECT_CLS}
        onChange={(e) => e.currentTarget.form?.requestSubmit()}
      >
        <option value="25">每页 25 条</option>
        <option value="50">每页 50 条</option>
        <option value="100">每页 100 条</option>
      </select>
      <button type="submit" className="min-h-11 rounded-lg border border-line bg-panel2 px-4 text-[14px] text-ink-dim transition-colors hover:text-ink">
        筛选
      </button>
      {hasFilters && (
        <Link href="/transactions" className="text-[13px] text-ink-faint transition-colors hover:text-ink">
          清除
        </Link>
      )}
      <Link
        href={historyHref}
        className="ml-auto inline-flex min-h-11 items-center rounded-lg border border-line px-3 text-[13px] text-ink-faint transition-colors hover:border-ink-faint hover:text-ink"
      >
        {type === 'REVERSAL'
          ? '退出冲正筛选'
          : showHistory ? '隐藏冲正历史' : `显示冲正历史${hiddenHistoryCount > 0 ? `（${hiddenHistoryCount}）` : ''}`}
      </Link>
      <a href={exportHref} className="text-[13px] text-ink-faint transition-colors hover:text-accent" download>
        {hasFilters ? '↓ 导出当前筛选 CSV' : '↓ 导出 CSV'}
      </a>
    </form>
  )
}
