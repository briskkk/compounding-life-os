'use client'

import { useEffect, useRef, useState, useTransition } from 'react'
import { useNavigateAfterWrite } from '@/lib/write-navigation'
import { confirmFundOfficialNav, previewFundOfficialNav } from '@/lib/actions'
import { cx, fmtMoney, fmtPrice } from '@/lib/format'
import type { FundNavConfirmationPreview } from '@/lib/services/fund-confirmations'
import { ReadOnlyNotice } from '@/components/ui/ui'
import { canConfirmFundShares } from '@/lib/engine/fund-order'
import { roundMoney } from '@/lib/engine/ledger'

interface FundConfirmationCardProps {
  transaction: {
    id: string
    type: 'BUY' | 'SELL'
    assetName: string
    assetSymbol: string
    accountName: string
    occurredAt: string
    navDate: string
    confirmationDate: string | null
    amount: number
    quantity: number | null
    fee: number
    currency: string
    navSource: string
  }
  canWrite: boolean
  initialOpen?: boolean
}

function roundedShares(value: number): number {
  return Math.round(value * 100) / 100
}

function fmtShares(value: number): string {
  return value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

export function FundConfirmationCard({ transaction, canWrite, initialOpen = false }: FundConfirmationCardProps) {
  const navigateAfterWrite = useNavigateAfterWrite()
  const sharesInputRef = useRef<HTMLInputElement>(null)
  const [preview, setPreview] = useState<FundNavConfirmationPreview | null>(null)
  const [confirmedShares, setConfirmedShares] = useState('')
  const [feeText, setFeeText] = useState(String(transaction.fee))
  const [netAmountOverride, setNetAmountOverride] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [open, setOpen] = useState(initialOpen)
  const [pending, startTransition] = useTransition()
  const isRedemption = transaction.type === 'SELL'
  const pendingRedemption = isRedemption && transaction.navSource === 'PENDING'
  const enteredFee = feeText.trim() === '' ? NaN : Number(feeText)
  const validFee = Number.isFinite(enteredFee) && enteredFee >= 0 && roundMoney(enteredFee) === enteredFee
  const netAmountText = netAmountOverride ?? (preview?.redemptionAmount != null && validFee && enteredFee <= preview.redemptionAmount
    ? (preview.redemptionAmount - enteredFee).toFixed(2)
    : '')
  const enteredNetAmount = netAmountText.trim() === '' ? NaN : Number(netAmountText)
  const validNetAmount = Number.isFinite(enteredNetAmount) && enteredNetAmount >= 0
    && roundMoney(enteredNetAmount) === enteredNetAmount
  const grossAmount = roundMoney(enteredNetAmount + enteredFee)
  const validRedemption = validFee && validNetAmount && roundMoney(grossAmount - enteredFee) === enteredNetAmount
  const enteredShares = Number(confirmedShares)
  const normalizedShares = Number.isFinite(enteredShares) && enteredShares > 0
    && Math.abs(enteredShares - roundedShares(enteredShares)) <= 1e-8
    ? roundedShares(enteredShares)
    : null
  const shareDifference = preview && normalizedShares != null
    ? roundedShares(normalizedShares - preview.calculatedQuantity)
    : null
  const sharesMatch = shareDifference != null && Math.abs(shareDifference) <= 0.005
  const canConfirm = isRedemption
    ? Boolean(preview) && validRedemption
    : preview != null && normalizedShares != null && canConfirmFundShares(preview.amount, preview.officialNav, normalizedShares)

  useEffect(() => {
    if (!preview || transaction.type !== 'BUY') return
    setConfirmedShares(preview.calculatedQuantity.toFixed(2))
    if (!canWrite) return
    requestAnimationFrame(() => {
      sharesInputRef.current?.focus()
      sharesInputRef.current?.select()
    })
  }, [canWrite, preview, transaction.type])

  const loadPreview = () => startTransition(async () => {
    setError(null)
    setNotice(null)
    const result = await previewFundOfficialNav(transaction.id)
    if (!result.ok || !result.data) {
      setError(result.ok ? '没有取得可核对的官方净值' : result.error)
      return
    }
    setPreview(result.data)
    setOpen(true)
  })

  const confirm = () => startTransition(async () => {
    if (!canWrite || pending || !preview || !canConfirm) return
    setError(null)
    setNotice(null)
    const result = await confirmFundOfficialNav(
      transaction.id,
      transaction.type === 'BUY' ? normalizedShares ?? undefined : undefined,
      isRedemption ? enteredFee : undefined,
      isRedemption ? enteredNetAmount : undefined,
    )
    if (!result.ok) {
      setError(result.error)
      return
    }
    // 确认成功后队列项应消失、持仓与流水应更新：走真实导航（P0-11）
    const message = transaction.type === 'SELL' ? '赎回已确认并入账' : '份额已确认并入账'
    navigateAfterWrite(result.warning
      ? { message: `${message}；${result.warning}`, tone: 'warn' }
      : { message, tone: 'ok' })
  })

  return (
    <article className={cx('fund-confirm-card', open && 'is-open')} data-transaction-id={transaction.id}>
      <button
        type="button"
        className="fund-confirm-card-summary"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="fund-confirm-state">{transaction.type === 'BUY' && transaction.navSource === 'PENDING' ? '待确认份额' : '待确认净值'}</span>
        <span className="fund-confirm-identity">
          <strong>{transaction.assetName}</strong>
          <small className="num">{transaction.assetSymbol} · {transaction.accountName}</small>
        </span>
        <span className="fund-confirm-date"><small>成交净值日</small><strong className="num">{transaction.navDate}</strong></span>
        <span className="fund-confirm-amount">
          <small>{pendingRedemption ? '赎回份额' : transaction.type === 'BUY' ? '申购金额' : '赎回金额'}</small>
          <strong className="num">{pendingRedemption ? `${fmtShares(transaction.quantity ?? 0)} 份` : fmtMoney(transaction.amount, transaction.currency)}</strong>
        </span>
        <span className="fund-confirm-chevron" aria-hidden="true">{open ? '−' : '+'}</span>
      </button>

      {open && (
        <div className="fund-confirm-workspace">
          <div className="fund-confirm-evidence">
            <div className="fund-confirm-step"><i>1</i><span><b>原始{transaction.type === 'BUY' ? '申购' : '赎回'}</b><small>{transaction.occurredAt} 下单 · 预计确认 {transaction.confirmationDate ?? '—'}{!pendingRedemption && ` · 费用 ${fmtMoney(transaction.fee, transaction.currency)}`}</small></span></div>
            <div className="fund-confirm-step"><i>2</i><span><b>官方净值</b><small>{preview ? `${fmtPrice(preview.officialNav)} · ${preview.source}` : '尚未读取，不会直接修改流水'}</small></span></div>
            <div className="fund-confirm-step"><i>3</i><span>
              <b>{transaction.type === 'SELL' ? '参考赎回金额（扣费前）' : '参考份额'}</b>
              <small>{!preview ? '读取净值后自动计算' : preview.redemptionAmount != null
                ? `${fmtShares(preview.calculatedQuantity)} 份 × ${fmtPrice(preview.officialNav)} = ${fmtMoney(preview.redemptionAmount, transaction.currency)}`
                : `${fmtMoney(preview.amount, transaction.currency)} ÷ ${fmtPrice(preview.officialNav)} = ${fmtShares(preview.calculatedQuantity)} 份`}</small>
            </span></div>
          </div>

          {!preview ? (
            <div className="fund-confirm-start">
              <p>{transaction.type === 'SELL' ? '读取成交净值日的官方净值，核对赎回金额。' : '读取成交净值日的官方净值，核对平台确认份额。'} 这一步只做预览，不写入账本。</p>
              <button type="button" disabled={pending} onClick={loadPreview}>{pending ? '正在读取…' : '读取官方净值并核对'}</button>
            </div>
          ) : (
            <form
              className="fund-confirm-check"
              onSubmit={(event) => {
                event.preventDefault()
                confirm()
              }}
            >
              {transaction.type === 'BUY' ? (
                <label htmlFor={`confirmed-shares-${transaction.id}`}>
                  <span>基金平台确认份额</span>
                  <div><input
                    ref={sharesInputRef}
                    id={`confirmed-shares-${transaction.id}`}
                    type="number"
                    min="0.01"
                    step="0.01"
                    inputMode="decimal"
                    disabled={!canWrite}
                    value={confirmedShares}
                    onChange={(event) => setConfirmedShares(event.target.value)}
                    placeholder={preview.calculatedQuantity.toFixed(2)}
                  /><em>份</em></div>
                  <small>已按官方净值预填；请以基金平台确认份额为准。</small>
                </label>
              ) : (
                <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                  <label htmlFor={`confirmed-fee-${transaction.id}`}>
                    <span>平台赎回手续费</span>
                    <div><input
                      id={`confirmed-fee-${transaction.id}`}
                      type="number"
                      min="0"
                      step="any"
                      inputMode="decimal"
                      required
                      disabled={!canWrite}
                      value={feeText}
                      onChange={(event) => setFeeText(event.target.value)}
                    /></div>
                    <small>无手续费填 0。</small>
                  </label>
                  <label htmlFor={`confirmed-net-amount-${transaction.id}`}>
                    <span>实际到账金额</span>
                    <div><input
                      id={`confirmed-net-amount-${transaction.id}`}
                      type="number"
                      min="0"
                      step="any"
                      inputMode="decimal"
                      required
                      disabled={!canWrite}
                      value={netAmountText}
                      onChange={(event) => setNetAmountOverride(event.target.value)}
                    /></div>
                    <small>按平台到账金额核对预填值。</small>
                  </label>
                </div>
              )}

              {isRedemption ? (
                <div className="fund-confirm-result" role="status">
                  <span>入账净额</span>
                  <strong className="num">{validRedemption ? fmtMoney(enteredNetAmount, transaction.currency, { maximumFractionDigits: 6 }) : '—'}</strong>
                  <small>{validRedemption ? `扣费前入账金额 ${fmtMoney(grossAmount, transaction.currency, { maximumFractionDigits: 6 })}` : '金额须为非负数，最多六位小数'}</small>
                </div>
              ) : (
                <div className={cx('fund-confirm-result', shareDifference == null ? 'is-idle' : sharesMatch ? 'is-match' : 'is-mismatch')} role="status">
                  <span>{shareDifference == null ? '等待输入平台份额' : sharesMatch ? '份额一致' : canConfirm ? '舍入差异' : '份额不一致'}</span>
                  <strong className="num">{shareDifference == null ? '—' : `${shareDifference > 0 ? '+' : ''}${fmtShares(shareDifference)} 份`}</strong>
                  <small>{sharesMatch ? '平台记录与账本推算一致，可以写入' : shareDifference == null ? '输入后显示与账本推算的差额' : canConfirm ? '按平台份额入账，申购金额与手续费保持不变' : '差异超出舍入范围，请核对金额、费用和净值日'}</small>
                </div>
              )}

              {canWrite ? (
                <button type="submit" className="fund-confirm-submit" disabled={pending || !canConfirm}>
                  {pending ? '正在写入…' : transaction.type === 'SELL' ? '确认赎回并入账' : '确认份额并入账'}
                </button>
              ) : <ReadOnlyNotice what="可以核对该笔流水，但不能替换流水号或份额" className="fund-confirm-readonly" />}
            </form>
          )}

          {(error || notice) && <p className={cx('fund-confirm-feedback', error ? 'is-error' : 'is-ok')}>{error ?? notice}</p>}
        </div>
      )}
    </article>
  )
}
