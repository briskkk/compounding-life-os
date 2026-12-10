'use client'

import Link from 'next/link'

const CONTROL_CLS = 'min-h-10 rounded-lg border border-line bg-panel2 px-3 text-[13px] text-ink-dim outline-none transition-colors focus:border-accent'

export function PositionSearchBar({
  accounts,
  group,
  sort,
  q,
  account,
  pnl,
  matched,
  total,
}: {
  accounts: { id: string; name: string }[]
  group?: string
  sort: string
  q: string
  account: string
  pnl: string
  matched: number
  total: number
}) {
  const hasFilter = Boolean(q || account || pnl)
  const resetParams = new URLSearchParams()
  if (group) resetParams.set('group', group)
  if (sort) resetParams.set('sort', sort)
  const resetHref = resetParams.toString() ? `/positions?${resetParams}` : '/positions'

  return (
    <form method="GET" action="/positions" className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
      {group && <input type="hidden" name="group" value={group} />}
      {sort && <input type="hidden" name="sort" value={sort} />}
      <input
        type="search"
        name="q"
        defaultValue={q}
        placeholder="搜标的 / 代码…"
        aria-label="搜索持仓标的或代码"
        className={`${CONTROL_CLS} w-44 text-ink placeholder:text-ink-faint`}
      />
      <select
        name="account"
        defaultValue={account}
        aria-label="按账户筛选持仓"
        className={CONTROL_CLS}
        onChange={(e) => e.currentTarget.form?.requestSubmit()}
      >
        <option value="">全部账户</option>
        {accounts.map((a) => (
          <option key={a.id} value={a.id}>{a.name}</option>
        ))}
      </select>
      <select
        name="pnl"
        defaultValue={pnl}
        aria-label="按盈亏状态筛选"
        className={CONTROL_CLS}
        onChange={(e) => e.currentTarget.form?.requestSubmit()}
      >
        <option value="">全部盈亏</option>
        <option value="gain">仅看盈利</option>
        <option value="loss">仅看亏损</option>
      </select>
      <button type="submit" className="min-h-10 rounded-lg border border-line bg-panel2 px-3 text-[13px] text-ink-dim hover:text-ink">
        筛选
      </button>
      {hasFilter && (
        <Link href={resetHref} className="text-[12px] text-ink-faint hover:text-ink">
          清除 ×
        </Link>
      )}
      <span className="num ml-auto text-[12px] text-ink-faint">
        {hasFilter ? `匹配 ${matched} / ${total} 项` : `共 ${total} 项`}
      </span>
    </form>
  )
}
