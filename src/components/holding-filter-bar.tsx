'use client'

// 看盘实时估值表的筛选条：名称/代码搜索、组合分组、未计入今日盈亏。
// 与排序一样把状态写进 URL，但用 history.replaceState + popstate 同步，
// 不触发服务端重新取数（这张表每 30 秒自轮询报价）。
import { cx } from '@/lib/format'
import type { WatchFilterValue } from '@/lib/engine/watch-filter'
import { UNASSIGNED_STRATEGY } from '@/lib/engine/strategy-allocation'

export type HoldingFilterValue = WatchFilterValue

export function HoldingFilterBar({
  value,
  groupCounts,
  matched,
  total,
  onChange,
}: {
  value: HoldingFilterValue
  /** 按 chip 统计的标的数；未出现的分组不渲染 chip。 */
  groupCounts: Map<string, number>
  matched: number
  total: number
  onChange: (next: HoldingFilterValue) => void
}) {
  const hasFilter = value.query.trim() !== '' || value.portfolio != null || value.onlyExcluded

  function patch(next: Partial<HoldingFilterValue>) {
    onChange({ ...value, ...next })
  }

  return (
    <div
      role="search"
      aria-label="看盘标的筛选"
      className="flex flex-wrap items-center gap-x-2 gap-y-2 border-b border-line px-4 py-3"
    >
      <input
        type="search"
        value={value.query}
        onChange={(event) => patch({ query: event.target.value })}
        onKeyDown={(event) => {
          if (event.key === 'Escape') patch({ query: '' })
        }}
        placeholder="搜索名称或代码"
        aria-label="搜索标的名称或代码"
        className="watch-filter-search num"
      />
      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
        {[...groupCounts.keys()].sort((a, b) => Number(a === UNASSIGNED_STRATEGY) - Number(b === UNASSIGNED_STRATEGY)
          || a.localeCompare(b, 'zh-CN')).map((name) => (
          <button
            key={name}
            type="button"
            aria-pressed={value.portfolio === name}
            onClick={() => patch({ portfolio: value.portfolio === name ? null : name })}
            className={cx('watch-filter-chip max-w-full [overflow-wrap:anywhere]', value.portfolio === name && 'is-active')}
          >
            {name} <span className="num">({groupCounts.get(name)})</span>
          </button>
        ))}
        <button
          type="button"
          aria-pressed={value.onlyExcluded}
          onClick={() => patch({ onlyExcluded: !value.onlyExcluded })}
          title="只留没有计入今日盈亏的标的：所示市场交易日缺少可用估值"
          className={cx('watch-filter-chip', value.onlyExcluded && 'is-active')}
        >
          未计入今日盈亏
        </button>
      </div>
      <div className="ml-auto flex items-center gap-3">
        <span className="num text-[12px] text-ink-faint" role="status" data-testid="watch-filter-count">
          显示 {matched} / {total} 个标的
        </span>
        {hasFilter && (
          <button
            type="button"
            onClick={() => onChange({ query: '', portfolio: null, onlyExcluded: false })}
            className="text-[12px] text-ink-faint transition-colors hover:text-ink"
          >
            清除筛选 ×
          </button>
        )}
      </div>
    </div>
  )
}
