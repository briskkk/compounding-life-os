'use client'

import { Children, useState, type ReactNode } from 'react'
import { btnGhostCls } from './fields'
import { TableScroll } from './table-scroll'

export const COLLAPSED_ROW_COUNT = 5

/** 表格默认只显示前几行，其余用同一按钮展开或收回。 */
export function CollapsibleTable({
  label,
  head,
  rows,
  preview = COLLAPSED_ROW_COUNT,
  tableClassName,
}: {
  label: string
  head: ReactNode
  rows: ReactNode
  preview?: number
  tableClassName?: string
}) {
  const items = Children.toArray(rows)
  const [open, setOpen] = useState(false)
  const hidden = Math.max(0, items.length - preview)
  const visible = open || hidden === 0 ? items : items.slice(0, preview)
  return (
    <div>
      <TableScroll label={label}>
        <table className={tableClassName}>
          {head}
          <tbody>{visible}</tbody>
        </table>
      </TableScroll>
      {hidden > 0 && (
        <div className="flex justify-center border-t border-line px-4 py-3">
          <button type="button" className={btnGhostCls} aria-expanded={open} onClick={() => setOpen((value) => !value)}>
            {open ? '收起' : `展开其余 ${hidden} 条`}
          </button>
        </div>
      )}
    </div>
  )
}
