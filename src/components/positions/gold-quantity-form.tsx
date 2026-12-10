'use client'

import { useState, type FormEvent } from 'react'
import { correctGoldQuantity } from '@/lib/actions'
import { useNavigateAfterWrite } from '@/lib/write-navigation'
import { FormMsg, btnCls, inputCls } from '@/components/ui/fields'
import { cx } from '@/lib/format'

export function GoldQuantityForm({
  assetId,
  suggestionGrams,
  canWrite,
}: {
  assetId: string
  suggestionGrams: number | null
  canWrite: boolean
}) {
  const navigateAfterWrite = useNavigateAfterWrite()
  const [pending, setPending] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  if (!canWrite) return <span title="没有可靠克数，仍用手工估值">没有克数，仍用手工估值</span>

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const grams = Number(form.get('grams'))
    setPending(true)
    setMsg(null)
    const result = await correctGoldQuantity({
      assetId,
      grams,
      applyBuyCost: form.get('applyBuyCost') === 'on',
    })
    setPending(false)
    if (result.ok) navigateAfterWrite({ message: '克数已记入账本' })
    else setMsg({ ok: false, text: result.error })
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-wrap items-center gap-2" title="不会按金价反推克数。确认后只补数量，已有买卖保持不变。">
      <span>没有克数，仍用手工估值</span>
      <input
        name="grams"
        type="number"
        min="0"
        step="0.01"
        required
        defaultValue={suggestionGrams ?? undefined}
        className={cx(inputCls, 'w-28')}
        aria-label="克数"
      />
      {suggestionGrams != null && (
        <label className="flex items-center gap-1">
          <input type="checkbox" name="applyBuyCost" defaultChecked />
          <span>买入记录约 {suggestionGrams.toFixed(2)} 克</span>
        </label>
      )}
      <button type="submit" disabled={pending} className={btnCls}>{pending ? '保存中…' : '确认克数'}</button>
      <FormMsg msg={msg} />
    </form>
  )
}
