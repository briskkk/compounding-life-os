'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import type { DailyReportScope } from '@/lib/daily-report-contract'
import { InvestmentDailyReport } from './investment-daily-report'
import { btnGhostCls } from './fields'

export function WatchDailyReport({ scope, today }: { scope: DailyReportScope; today: string }) {
  const requested = useSearchParams().get('report') === '1'
  const [open, setOpen] = useState(requested)
  const panel = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const title = useId()

  useEffect(() => {
    if (requested) setOpen(true)
  }, [requested])

  useEffect(() => {
    if (open && panel.current && !panel.current.open) panel.current.showModal()
  }, [open])

  function closed() {
    setOpen(false)
    const url = new URL(window.location.href)
    if (url.searchParams.get('report') === '1') {
      url.searchParams.delete('report')
      window.history.replaceState(null, '', url)
    }
    trigger.current?.focus()
  }

  return (
    <>
      <button ref={trigger} type="button" className={btnGhostCls} aria-haspopup="dialog" onClick={() => setOpen(true)}>投资日报</button>
      <dialog ref={panel} className="daily-report-dialog" aria-labelledby={title} onClose={closed}>
        <header className="daily-report-dialog-heading">
          <h2 id={title}>投资日报</h2>
          <button type="button" className={btnGhostCls} onClick={() => panel.current?.close()}>关闭</button>
        </header>
        {open && <InvestmentDailyReport key={`${scope.userId}:${scope.familyId}`} scope={scope} today={today} />}
      </dialog>
    </>
  )
}
