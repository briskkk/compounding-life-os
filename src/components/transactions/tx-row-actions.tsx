'use client'

import { useState } from 'react'
import { reverseTransaction } from '@/lib/actions'
import { useConfirm } from '@/components/ui/confirm-dialog'
import { useQuickEntry } from '@/components/layout/quick-entry-drawer'
import { useNavigateAfterWrite } from '@/lib/write-navigation'
import type { TxType } from '@/lib/engine/types'

export function TxRowActions({
  id,
  label,
  accountId,
  assetId,
  type,
  date,
  quantity,
  price,
  amount,
  fee,
  note,
}: {
  id: string
  label: string
  accountId: string
  assetId: string
  type: TxType
  date: string
  quantity: string
  price: string
  amount: string
  fee: string
  note: string
}) {
  const confirm = useConfirm()
  const { openQuickEntry } = useQuickEntry()
  const navigateAfterWrite = useNavigateAfterWrite()
  const [pending, setPending] = useState(false)

  async function reverseAndCorrect() {
    if (pending) return
    const ok = await confirm({
      title: '冲正并更正这笔流水？',
      description: label,
      impacts: [
        '先冲正作废原流水及其结算腿（保留 REVERSAL 审计记录）',
        '随即打开快捷录入抽屉并预填原数据，修改后重新入账',
      ],
      confirmLabel: '冲正并打开更正',
      tone: 'danger',
    })
    if (!ok) return
    setPending(true)
    const res = await reverseTransaction(id)
    setPending(false)
    if (!res.ok) {
      navigateAfterWrite({ message: `冲正失败：${res.error}`, tone: 'warn' })
      return
    }
    navigateAfterWrite({ message: '原流水已冲正，请在右侧抽屉修改后重新入账', tone: 'ok' })
    openQuickEntry({
      title: '更正并重新录入流水',
      accountId,
      assetId,
      type,
      date,
      quantity,
      price,
      amount,
      fee,
      note,
    })
  }

  return (
    <span className="inline-flex items-center gap-2.5">
      <button
        type="button"
        onClick={() => openQuickEntry({ title: '再记一笔', accountId, assetId, type })}
        className="text-[13px] text-ink-faint transition-colors hover:text-accent"
      >
        再记一笔
      </button>
      <button
        type="button"
        disabled={pending}
        onClick={() => { void reverseAndCorrect() }}
        className="text-[13px] text-ink-faint transition-colors hover:text-accent disabled:opacity-40"
      >
        {pending ? '冲正中…' : '更正'}
      </button>
    </span>
  )
}
