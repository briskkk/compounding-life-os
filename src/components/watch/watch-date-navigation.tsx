'use client'

import { useTransition } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { cx } from '@/lib/format'
import { PendingNavLink } from '@/components/layout/pending-nav-link'
import { TerminalIcon } from '@/components/ui/terminal-icon'

export interface WatchDates {
  selected: string | null
  latest: string | null
  previous: string | null
  next: string | null
}

const control = 'inline-flex min-h-11 items-center justify-center rounded-md border border-line bg-panel px-2.5 text-xs text-ink hover:bg-panel2 sm:min-h-9'
const arrow = cx(control, 'min-w-11 px-0 sm:min-w-9')

function DateArrow({ href, date, previous = false }: { href: string | null; date: string | null; previous?: boolean }) {
  const label = previous ? '上一交易日' : '下一交易日'
  const icon = <TerminalIcon name="chevron" className={cx('size-4', previous && 'rotate-180')} />
  return href ? (
    <PendingNavLink href={href} scroll={false} aria-label={label} title={date ?? undefined} className={arrow}>{icon}</PendingNavLink>
  ) : (
    <button type="button" aria-label={label} disabled className={cx(arrow, 'opacity-40')}>{icon}</button>
  )
}

export function WatchDateNavigation({ dates, today }: { dates: WatchDates; today: string }) {
  const pathname = usePathname()
  const router = useRouter()
  const searchParams = useSearchParams()
  const [pending, startTransition] = useTransition()
  const day = dates.selected ?? dates.latest ?? today

  function hrefFor(date: string | null) {
    const params = new URLSearchParams(searchParams.toString())
    if (date) params.set('date', date)
    else params.delete('date')
    const search = params.toString()
    return search ? `${pathname}?${search}` : pathname
  }

  return (
    <nav aria-label="看盘日期" className="flex flex-wrap items-center gap-1.5 sm:ml-auto">
      <DateArrow href={dates.previous ? hrefFor(dates.previous) : null} date={dates.previous} previous />
      <form className="flex items-center gap-1.5" aria-busy={pending} onSubmit={(event) => {
        event.preventDefault()
        const date = new FormData(event.currentTarget).get('date')
        if (typeof date !== 'string' || !date || date === day) return
        startTransition(() => router.push(hrefFor(date), { scroll: false }))
      }}>
        <input key={day} type="date" name="date" aria-label="选择看盘日期" defaultValue={day} max={today} required className={cx(control, 'num w-[8.5rem] appearance-auto [color-scheme:inherit]')} />
        <button type="submit" disabled={pending} className={control}>{pending ? '加载中' : '查看'}</button>
      </form>
      <DateArrow href={dates.next ? hrefFor(dates.next === dates.latest ? null : dates.next) : null} date={dates.next} />
      {dates.selected && <PendingNavLink href={hrefFor(null)} scroll={false} className="inline-flex min-h-11 items-center px-1.5 text-xs text-accent hover:underline sm:min-h-9">回到最新</PendingNavLink>}
    </nav>
  )
}
