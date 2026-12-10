'use client'

import { useState } from 'react'
import { useNavigateAfterWrite } from '@/lib/write-navigation'
import { confirmFundOfficialNav, previewFundOfficialNav } from '@/lib/actions'
import type { FundNavConfirmationPreview } from '@/lib/services/fund-confirmations'
import { fmtMoney, fmtPrice } from '@/lib/format'
import { btnCls, btnGhostCls } from '@/components/ui/fields'

interface BatchItem {
  id: string
  type: 'BUY' | 'SELL'
  assetName: string
  assetSymbol: string
  navDate: string
  currency: string
  fee: number
}

interface ReadyItem {
  item: BatchItem
  preview: FundNavConfirmationPreview
}

function roundedShares(value: number): number {
  return Math.round(value * 100) / 100
}

export function FundConfirmationBatchBar({ items }: { items: BatchItem[] }) {
  const navigateAfterWrite = useNavigateAfterWrite()
  const [fetching, setFetching] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [progress, setProgress] = useState('')
  const [ready, setReady] = useState<ReadyItem[]>([])
  const [waitingCount, setWaitingCount] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)

  if (items.length === 0) return null

  async function fetchAllNavs() {
    setFetching(true)
    setError(null)
    setProgress(`正在拉取 0 / ${items.length}…`)
    const nextReady: ReadyItem[] = []
    let waiting = 0
    const results = await Promise.allSettled(
      items.map(async (item) => {
        const res = await previewFundOfficialNav(item.id)
        return { item, res }
      }),
    )
    for (const r of results) {
      if (r.status === 'fulfilled' && r.value.res.ok && r.value.res.data) {
        nextReady.push({ item: r.value.item, preview: r.value.res.data })
      } else {
        waiting += 1
      }
    }
    setReady(nextReady)
    setWaitingCount(waiting)
    setProgress('')
    setFetching(false)
  }

  async function confirmAllReady() {
    if (ready.length === 0 || confirming) return
    setConfirming(true)
    setError(null)
    let okCount = 0
    const failedNames: string[] = []
    for (let i = 0; i < ready.length; i++) {
      const { item, preview } = ready[i]
      setProgress(`正在确认 ${i + 1} / ${ready.length}：${item.assetName}…`)
      const isRedemption = item.type === 'SELL'
      const fee = isRedemption ? item.fee : undefined
      const netAmount = isRedemption && preview.redemptionAmount != null
        ? Math.max(0, Math.round((preview.redemptionAmount - item.fee) * 100) / 100)
        : undefined
      const shares = !isRedemption ? roundedShares(preview.calculatedQuantity) : undefined
      const res = await confirmFundOfficialNav(item.id, shares, fee, netAmount)
      if (res.ok) okCount += 1
      else failedNames.push(`${item.assetName}（${res.error}）`)
    }
    setConfirming(false)
    setProgress('')
    if (okCount > 0) {
      const summary = failedNames.length > 0
        ? `已批量确认 ${okCount} 笔；${failedNames.length} 笔未通过：${failedNames.join('；')}`
        : `已按官方净值批量确认 ${okCount} 笔基金交易`
      setReady([])
      navigateAfterWrite({ message: summary, tone: failedNames.length > 0 ? 'warn' : 'ok' })
    } else if (failedNames.length > 0) {
      setError(`批量确认未成功：${failedNames.join('；')}`)
    }
  }

  return (
    <div className="mb-4 rounded-lg border border-line bg-panel2/40 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <strong className="text-[14px] font-medium text-ink">批量核对助手</strong>
          <p className="mt-0.5 text-[12px] text-ink-faint">
            一键拉取已公布净值并批量确认；有差异可展开单笔修改。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={fetching || confirming}
            onClick={fetchAllNavs}
            className={btnGhostCls}
          >
            {fetching ? '正在拉取净值…' : `拉取全部官方净值（${items.length} 笔）`}
          </button>
          {ready.length > 0 && (
            <button
              type="button"
              disabled={confirming || fetching}
              onClick={confirmAllReady}
              className={btnCls}
            >
              {confirming ? '批量确认中…' : `确认全部就绪项（${ready.length} 笔）`}
            </button>
          )}
        </div>
      </div>

      {progress && <p className="mt-2 text-[12px] text-accent">{progress}</p>}
      {error && <p role="alert" className="mt-2 text-[12px] text-danger">{error}</p>}

      {waitingCount != null && !fetching && (
        <div className="mt-3 border-t border-line pt-3 text-[12px]">
          <div className="flex flex-wrap items-center gap-3 text-ink-dim">
            <span>
              官方净值已就绪：<b className="num text-info">{ready.length}</b> 笔
            </span>
            {waitingCount > 0 && (
              <span>
                净值尚未公布或拉取失败：<b className="num text-amber">{waitingCount}</b> 笔
              </span>
            )}
          </div>
          {ready.length > 0 && (
            <ul className="mt-2 grid gap-1.5 md:grid-cols-2">
              {ready.map(({ item, preview }) => (
                <li
                  key={item.id}
                  className="flex items-center justify-between gap-2 rounded border border-line/70 bg-panel px-3 py-1.5 text-[12px]"
                >
                  <span className="truncate text-ink">
                    {item.assetName} <span className="num text-ink-faint">{item.navDate}</span>
                  </span>
                  <span className="num shrink-0 text-ink-dim">
                    净值 {fmtPrice(preview.officialNav)} ·{' '}
                    {item.type === 'SELL' && preview.redemptionAmount != null
                      ? fmtMoney(preview.redemptionAmount, item.currency)
                      : `${roundedShares(preview.calculatedQuantity).toFixed(2)} 份`}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
