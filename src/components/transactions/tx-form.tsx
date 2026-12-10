'use client'

// 手工录入流水；基金资产启用智能录入（按金额申购 / 卖出自动关联当前份额，ADR-012）
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useNavigateAfterWrite } from '@/lib/write-navigation'
import { createTransaction } from '@/lib/actions'
import { Field, FormMsg, btnCls, btnGhostCls, inputCls } from '@/components/ui/fields'
import { AssetPicker } from '@/components/ui/asset-picker'
import { TX_TYPE_LABEL } from '@/lib/labels'
import type { TxType } from '@/lib/engine/types'
import { estimateShares, fundConfirmationDate, fundNavDate, fundSettlementDate, isQdiiFund } from '@/lib/engine/fund-order'
import { isFundPurchaseSuspended, purchaseFeeReference } from '@/lib/engine/fund-policy'
import { cx, fmtDate, fmtMoney, fmtPrice, fmtQty } from '@/lib/format'
import { transactionPayment } from '@/lib/engine/transaction-payment'
import { defaultTransactionDate, isAShareAsset, isUSShareAsset } from '@/lib/engine/trade-time'

const NEEDS_QTY: TxType[] = ['BUY', 'SELL', 'TRANSFER_IN', 'TRANSFER_OUT']
const NEEDS_PRICE: TxType[] = ['BUY', 'SELL']

/** 卖出时按账户 + 资产定位的当前持仓（服务端折叠注入） */
export interface HoldingInfo {
  quantity: number
  availableQty: number
}

/** 基金最新净值/盘中估算（来自 /api/prices 基金通道） */
interface FundQuote {
  price: number
  source: 'OFFICIAL' | 'ESTIMATE'
  confidencePct?: number
}

function parseNum(text: string): number | null {
  const trimmed = text.trim()
  if (trimmed === '') return null
  const n = Number(trimmed)
  return Number.isFinite(n) ? n : null
}

/** 幂等键：同一次录入重试沿用同一键，成功写入后轮换 */
function newRequestKey(): string {
  const random = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`
  return `web:${random}`
}

export interface TxFormPrefill {
  accountId?: string
  assetId?: string
  type?: TxType
  date?: string
  quantity?: string
  price?: string
  amount?: string
  fee?: string
  note?: string
}

export function TxForm({
  accounts,
  assets,
  holdings = {},
  initialAccountId,
  initialAssetId,
  prefill,
  lockAccount = false,
  layout = 'compact',
  onSuccess,
}: {
  accounts: { id: string; name: string; currency: string; settlementAccountId: string | null; settlementAccountName: string | null }[]
  assets: {
    id: string
    symbol: string
    name: string
    cls: string
    currency: string
    fundPolicy?: {
      purchaseFeeRate: number
      redemptionFeeRules: string
      purchaseSuspendedFrom: string | null
      purchaseSuspendedUntil: string | null
      sourceName: string
    } | null
  }[]
  /** `${accountId}:${assetId}` → 当前持仓（卖出关联与超卖拦截用） */
  holdings?: Record<string, HoldingInfo>
  initialAccountId?: string
  initialAssetId?: string
  prefill?: TxFormPrefill
  lockAccount?: boolean
  layout?: 'compact' | 'wide'
  onSuccess?: () => void
}) {
  const navigateAfterWrite = useNavigateAfterWrite()
  const effectiveInitialAccountId = prefill?.accountId ?? initialAccountId
  const effectiveInitialAssetId = prefill?.assetId ?? initialAssetId
  const requestedAsset = assets.find((asset) => asset.id === effectiveInitialAssetId)
  const firstAccount = accounts.find((account) => account.id === effectiveInitialAccountId)
    ?? accounts.find((account) => account.currency === requestedAsset?.currency)
    ?? accounts[0]
  const initialAsset = assets.find((asset) => asset.id === effectiveInitialAssetId && asset.currency === firstAccount?.currency)
    ?? assets.find((asset) => asset.currency === firstAccount?.currency && asset.cls !== 'CASH')
    ?? assets.find((asset) => asset.currency === firstAccount?.currency)
  const defaultType: TxType = prefill?.type ?? (requestedAsset?.cls === 'CASH' ? 'DEPOSIT' : 'BUY')
  const [type, setType] = useState<TxType>(defaultType)
  const [accountId, setAccountId] = useState(firstAccount?.id ?? '')
  const [settle, setSettle] = useState(Boolean(firstAccount?.settlementAccountName))
  const [assetId, setAssetId] = useState(initialAsset?.id ?? '')
  const [pending, setPending] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string; tone?: 'ok' | 'warn' | 'error' } | null>(null)
  // 字段级校验错误（来自服务端 fieldErrors），就地展示并聚焦首个出错字段
  const [fieldErrors, setFieldErrors] = useState<Record<string, string> | null>(null)
  // 幂等键：一次录入内容对应一个键；成功后轮换，重复提交由服务端折叠为同一笔
  const requestKeyRef = useRef<string>(newRequestKey())
  const submittingRef = useRef(false)
  const formRef = useRef<HTMLFormElement>(null)
  const [dateText, setDateText] = useState(prefill?.date || fmtDate(new Date()))
  const [qtyText, setQtyText] = useState(prefill?.quantity ?? '')
  const [priceText, setPriceText] = useState(prefill?.price ?? '')
  const [amountText, setAmountText] = useState(prefill?.amount ?? '')
  const [feeText, setFeeText] = useState(prefill?.fee ?? '0')
  const [continueEntry, setContinueEntry] = useState(false)
  const [extraAssets, setExtraAssets] = useState<typeof assets>([])
  // 基金智能录入状态
  const [fundMode, setFundMode] = useState<'amount' | 'shares'>('amount')
  // 15:00 临界选择：前 = 按当日净值确认，后 = 按次一交易日净值确认（默认按当日）
  const [beforeCutoff, setBeforeCutoff] = useState(true)
  const [fundQuote, setFundQuote] = useState<FundQuote | null>(null)
  const [fundQuoteState, setFundQuoteState] = useState<'idle' | 'loading' | 'error'>('idle')
  const [knownRedemptionNav, setKnownRedemptionNav] = useState(false)
  const [settleDateText, setSettleDateText] = useState('')
  const [settleTouched, setSettleTouched] = useState(false)

  const allAssets = extraAssets.length > 0 ? [...assets, ...extraAssets] : assets
  const selectedAccount = accounts.find((account) => account.id === accountId)
  const selectedAsset = allAssets.find((asset) => asset.id === assetId)
  const isLongTermAsset = selectedAsset?.cls === 'HUAWEI_STOCK'
  const isFund = selectedAsset?.cls === 'FUND'
  const isFundPurchase = isFund && type === 'BUY'
  const isFundRedemption = isFund && type === 'SELL'
  const compatibleAssets = allAssets.filter((asset) => asset.currency === selectedAccount?.currency)
  const routesCash = selectedAsset?.cls === 'CASH'
    && selectedAccount?.settlementAccountId
    && selectedAccount.settlementAccountId !== selectedAccount.id

  const holding = holdings[`${accountId}:${assetId}`] ?? null
  const qdii = isFund ? isQdiiFund(selectedAsset?.symbol ?? '', selectedAsset?.name) : false
  const orderDate = new Date(`${dateText}T12:00:00+08:00`)
  // 以 15:00 前/后选择构造临界探针（前后各留余量），决定成交净值所属日
  const cutoffProbe = new Date(`${dateText}T${beforeCutoff ? '09' : '16'}:00:00+08:00`)
  const navDate = dateText && (isFundPurchase || isFundRedemption)
    ? fundNavDate(orderDate, { qdii, submittedAt: cutoffProbe })
    : null
  const defaultSettleDate = isFundRedemption && navDate
    ? fundSettlementDate(navDate, { qdii })
    : null
  const confirmationDate = navDate ? fundConfirmationDate(navDate, { qdii }) : null
  const effectiveSettleDateText = settleTouched ? settleDateText : (defaultSettleDate ? fmtDate(defaultSettleDate) : '')
  const fundNavLabel = navDate ? fmtDate(navDate) : null
  const today = fmtDate(new Date())
  const canBackfillRedemption = isFundRedemption && fundNavLabel != null && fundNavLabel < today
  const pendingRedemption = isFundRedemption && !(canBackfillRedemption && knownRedemptionNav)
  const availableShares = holding?.availableQty ?? 0
  const fundPolicy = selectedAsset?.fundPolicy ?? null
  const purchaseSuspended = Boolean(dateText && isFundPurchase && fundPolicy && isFundPurchaseSuspended(orderDate, {
    purchaseSuspendedFrom: fundPolicy.purchaseSuspendedFrom ? new Date(fundPolicy.purchaseSuspendedFrom) : null,
    purchaseSuspendedUntil: fundPolicy.purchaseSuspendedUntil ? new Date(fundPolicy.purchaseSuspendedUntil) : null,
  }))

  // 基金资产选中后按成交净值日拉取：历史日期必须精确取当日官方净值，不能混用最新净值。
  useEffect(() => {
    if (!isFundPurchase || !selectedAsset || !fundNavLabel) {
      setFundQuote(null)
      setFundQuoteState('idle')
      return
    }
    let alive = true
    setFundQuote(null)
    setFundQuoteState('loading')
    fetch(`/api/prices?symbols=${encodeURIComponent(selectedAsset.symbol)}&date=${fundNavLabel}`, { cache: 'no-store' })
      .then((r) => r.json() as Promise<{ quotes?: { symbol: string; price: number; source: string; confidencePct?: number }[] }>)
      .then((data) => {
        if (!alive) return
        const q = data.quotes?.find((item) => item.symbol === selectedAsset.symbol)
        if (q && q.price > 0) {
          setFundQuote({
            price: q.price,
            source: q.source === 'EASTMONEY-FUND' ? 'OFFICIAL' : 'ESTIMATE',
            confidencePct: q.confidencePct,
          })
          setFundQuoteState('idle')
        } else {
          setFundQuote(null)
          setFundQuoteState('error')
        }
      })
      .catch(() => {
        if (!alive) return
        setFundQuote(null)
        setFundQuoteState('error')
    })
    return () => { alive = false }
  }, [isFundPurchase, selectedAsset, fundNavLabel])

  const amount = parseNum(amountText)
  const price = parseNum(priceText)
  const quantity = parseNum(qtyText)
  const fee = parseNum(feeText)
  const tradeAmount = isFund && type === 'BUY' && fundMode === 'amount'
    ? amount
    : amount ?? (quantity != null && price != null ? quantity * price : null)
  const paymentPreview = !pendingRedemption && tradeAmount != null && tradeAmount > 0 && fee != null && fee >= 0
    && (type === 'BUY' || type === 'SELL')
    ? transactionPayment({ type, amount: tradeAmount, fee })
    : null

  // 按金额申购的预计份额仅供录入预览，不写入账本持仓。
  const estimatedShareQty = isFund && type === 'BUY' && fundMode === 'amount' && amount != null && fundQuote
    ? estimateShares(amount, fundQuote.price)
    : null
  const sellOvershoot = type === 'SELL' && quantity != null && holding != null && quantity > holding.availableQty + 1e-8
  const purchaseFeeEstimate = isFund && type === 'BUY' && fundPolicy && amount != null
    ? purchaseFeeReference(amount, fundPolicy.purchaseFeeRate)
    : 0

  function switchType(next: TxType) {
    setType(next)
    setFundQuoteState('idle')
    setKnownRedemptionNav(false)
    setPriceText('')
    setSettleTouched(false)
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    // 连击 / 回车重复触发：同一次提交只允许在途一笔（服务端幂等键是第二道保护）
    if (submittingRef.current) return
    const form = e.currentTarget
    const fd = new FormData(form)
    let qty = quantity
    let px = price
    let amt = amount
    let navSource: 'OFFICIAL' | 'ESTIMATE' | 'PENDING' | null = null
    let navDateValue: Date | null = null
    let settleDateValue: Date | null = null

    if (isFund && type === 'BUY' && fundMode === 'amount') {
      // 按金额申购只记录本金；净值与份额必须在基金核对台确认后才写入持仓。
      if (amt == null || amt <= 0) {
        setFieldErrors({ amount: '请填写大于 0 的申购金额' })
        setMsg({ ok: false, text: '请填写申购金额' })
        focusFirstInvalidField(form)
        return
      }
      if (!settle) {
        setMsg({ ok: false, text: '份额待确认的基金申购必须联动资金账户；请先配置资金账户并勾选现金联动结算' })
        return
      }
      px = null
      qty = null
      navSource = 'PENDING'
      navDateValue = navDate
    } else if (pendingRedemption) {
      px = null
      amt = null
      navSource = 'PENDING'
      navDateValue = navDate
    } else if (isFund && (type === 'BUY' || type === 'SELL')) {
      navSource = isFundPurchase ? fundQuote?.source ?? null : null
      navDateValue = navDate
    }
    if ((type === 'BUY' || type === 'SELL') && amt == null && qty != null && px != null) {
      amt = qty * px
    }
    if (isFundRedemption && (!pendingRedemption || settle) && effectiveSettleDateText) {
      settleDateValue = new Date(`${effectiveSettleDateText}T12:00:00+08:00`)
    }

    if (sellOvershoot) {
      setFieldErrors({ quantity: `可卖份额不足：当前可卖 ${fmtQty(holding!.availableQty)} 份` })
      setMsg({ ok: false, text: `可卖份额不足：当前可卖 ${fmtQty(holding!.availableQty)} 份` })
      focusFirstInvalidField(form)
      return
    }
    if (purchaseSuspended) {
      setMsg({ ok: false, text: '该基金在所选日期暂停申购；请核对规则来源或改用正确日期' })
      return
    }

    submittingRef.current = true
    setPending(true)
    setMsg(null)
    setFieldErrors(null)
    const res = await createTransaction({
      accountId,
      assetId: String(fd.get('assetId')),
      type,
      quantity: qty,
      price: px,
      amount: amt ?? 0,
      fee: pendingRedemption ? 0 : fee ?? 0,
      occurredAt: defaultTransactionDate(dateText, selectedAsset),
      navDate: navDateValue,
      navSource,
      settlementDate: settleDateValue,
      note: (fd.get('note') as string) || null,
      settleCash: !isLongTermAsset && settle && ['BUY', 'SELL', 'DIVIDEND', 'INTEREST', 'FEE'].includes(type),
    }, requestKeyRef.current)
    submittingRef.current = false
    setPending(false)
    if (res.ok) {
      const base = res.data?.replayed
        ? '这笔提交已在账本中，重复提交已自动忽略'
        : navSource === 'PENDING'
          ? pendingRedemption ? '赎回已登记，成交净值和金额待确认' : '申购已写入账本，净值与份额待官方确认'
          : isLongTermAsset ? '长期资产记录已保存' : '已写入账本，快照已重建'
      requestKeyRef.current = newRequestKey()
      if (continueEntry) {
        const noteInput = form.elements.namedItem('note') as HTMLInputElement | null
        if (noteInput) noteInput.value = ''
        setMsg({ ok: true, text: `${base}，可继续录入下一笔`, tone: res.warning ? 'warn' : 'ok' })
      } else {
        form.reset()
        setType(defaultType)
        setSettle(Boolean(selectedAccount?.settlementAccountName))
      }
      setQtyText('')
      setPriceText('')
      setAmountText('')
      setFeeText('0')
      setKnownRedemptionNav(false)
      setSettleTouched(false)
      // 写入成功后走真实导航并带一次性提示（P0-11：不再依赖 router.refresh 的应用顺序）；
      // 快照重建失败等未完成部分必须以警告语气展示，不能当作成功。
      navigateAfterWrite(res.warning
        ? { message: base + '；' + res.warning, tone: 'warn' }
        : { message: base, tone: 'ok' })
      if (!continueEntry) onSuccess?.()
    } else {
      setFieldErrors(res.fieldErrors ?? null)
      setMsg({ ok: false, text: res.error })
      focusFirstInvalidField(form)
    }
  }

  /** 聚焦第一个标记为无效的控件，让用户不必自己找 */
  function focusFirstInvalidField(form: HTMLFormElement | null) {
    requestAnimationFrame(() => {
      const target = form?.querySelector<HTMLElement>('[aria-invalid="true"]')
        ?? formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')
      target?.focus()
    })
  }

  const fundPreview = isFund && (type === 'BUY' || type === 'SELL')

  return (
    <form ref={formRef} onSubmit={onSubmit} className={cx(layout === 'wide' ? 'tx-form-wide' : 'space-y-3')}>
      <div className="tx-form-core">
        <div className="tx-form-date-type grid grid-cols-2 gap-3">
          <Field label="日期" fieldKey="occurredAt" error={fieldErrors?.occurredAt}>
            <input
              name="occurredAt"
              type="date"
              required
              value={dateText}
              onChange={(e) => {
                setDateText(e.target.value)
                setKnownRedemptionNav(false)
                setPriceText('')
                setSettleTouched(false)
              }}
              className={inputCls}
            />
            {selectedAsset && isAShareAsset(selectedAsset) && <span className="text-xs text-ink-faint">默认成交时间 10:00</span>}
            {selectedAsset && isUSShareAsset(selectedAsset) && <span className="text-xs text-ink-faint">填写美东交易日 · 默认美东 12:00</span>}
          </Field>
          <Field label="类型">
            <select className={inputCls} value={type} onChange={(e) => switchType(e.target.value as TxType)}>
              {Object.entries(TX_TYPE_LABEL).filter(([key]) => (
                isLongTermAsset
                  ? key === 'BUY' || key === 'SELL' || key === 'DIVIDEND' || key === 'VALUATION'
                  : key !== 'REVERSAL' && key !== 'VEST' && key !== 'SHARE_ADJUSTMENT' && key !== 'COST_ADJUSTMENT'
              )).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field label="账户" className="tx-form-account" fieldKey="accountId" error={fieldErrors?.accountId}>
          {lockAccount ? (
            <div className={`${inputCls} flex items-center justify-between`}>
              <span>{selectedAccount?.name ?? '—'}</span>
              <span className="text-[12px] text-ink-faint">当前账户</span>
            </div>
          ) : (
            <select
              name="accountId"
              required
              className={inputCls}
              value={accountId}
              onChange={(e) => {
                const nextId = e.target.value
                const nextAccount = accounts.find((account) => account.id === nextId)
                setAccountId(nextId)
                setSettle(Boolean(nextAccount?.settlementAccountName))
                if (selectedAsset?.currency !== nextAccount?.currency) {
                  const nextAsset = assets.find((asset) => asset.currency === nextAccount?.currency && asset.cls !== 'CASH')
                    ?? assets.find((asset) => asset.currency === nextAccount?.currency)
                  setAssetId(nextAsset?.id ?? '')
                  setKnownRedemptionNav(false)
                  setPriceText('')
                }
              }}
            >
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        {/* 资产选择器不使用 <label> 包裹（label 的激活行为会把第二次点击派发到浮层按钮，导致下拉闪开闪关） */}
        <div className="tx-form-asset">
          <span className="mb-1 block text-[13px] text-ink-faint">资产</span>
          <AssetPicker
            assets={compatibleAssets}
            value={assetId}
            defaultCurrency={selectedAccount?.currency ?? 'CNY'}
            onAssetCreated={(created) => {
              setExtraAssets((prev) => [...prev, { ...created, fundPolicy: null }])
              setAssetId(created.id)
              setKnownRedemptionNav(false)
              setPriceText('')
              setSettleTouched(false)
            }}
            onChange={(next) => {
              setAssetId(next)
              setKnownRedemptionNav(false)
              setPriceText('')
              setSettleTouched(false)
            }}
          />
          {fieldErrors?.assetId && <span role="alert" className="mt-1 block text-[12px] text-danger">{fieldErrors.assetId}</span>}
        </div>
      </div>

      <div className={cx('tx-form-workbench', fundPreview && 'tx-form-workbench-with-preview')}>
        <div className="tx-form-entry">
          <div className="tx-form-options">
            {/* 基金申购：按金额（默认）/ 按份额 */}
            {isFund && type === 'BUY' && (
              <fieldset className="tx-form-option-group">
                <legend>申购方式</legend>
                <div className="tx-form-segment">
                  {([['amount', '按金额申购'], ['shares', '按份额录入']] as const).map(([mode, label]) => (
                    <button
                      key={mode}
                      type="button"
                      aria-pressed={fundMode === mode}
                      onClick={() => setFundMode(mode)}
                      className={cx(
                        'min-h-11 flex-1 rounded-lg border px-3 text-[13px] transition-colors',
                        fundMode === mode ? 'border-accent bg-accent text-bg' : 'border-line text-ink-dim hover:border-ink-faint',
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </fieldset>
            )}

            {/* 基金买卖：15:00 临界选择（决定按当日净值还是次一交易日净值确认） */}
            {isFund && (type === 'BUY' || type === 'SELL') && (
              <fieldset className="tx-form-option-group">
                <legend>提交时间</legend>
                <div className="tx-form-segment">
                  {([[true, '15:00 前'], [false, '15:00 后']] as const).map(([before, label]) => (
                    <button
                      key={String(before)}
                      type="button"
                      aria-pressed={beforeCutoff === before}
                      onClick={() => {
                        setBeforeCutoff(before)
                        setKnownRedemptionNav(false)
                        setPriceText('')
                        setSettleTouched(false)
                      }}
                      className={cx(
                        'min-h-11 flex-1 rounded-lg border px-3 text-[13px] transition-colors',
                        beforeCutoff === before ? 'border-accent bg-accent text-bg' : 'border-line text-ink-dim hover:border-ink-faint',
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </fieldset>
            )}
          </div>

          {canBackfillRedemption && (
            <label className="flex min-h-11 items-center gap-2 text-[13px] text-ink-dim">
              <input
                type="checkbox"
                checked={knownRedemptionNav}
                onChange={(event) => setKnownRedemptionNav(event.target.checked)}
                className="accent-[#79bfff]"
              />
              补录已成交赎回
            </label>
          )}
          <div className="tx-form-values grid grid-cols-2 gap-3">
        {NEEDS_QTY.includes(type) && !(isFund && type === 'BUY' && fundMode === 'amount') && (
          <div className={cx('min-w-0', pendingRedemption && 'col-span-2')}>
            <div className={cx(pendingRedemption && 'flex items-end gap-2')}>
              <Field label={isFundRedemption ? '赎回份额' : '数量'} className="min-w-0 flex-1" fieldKey="quantity" error={fieldErrors?.quantity}>
                <input
                  name="quantity"
                  type="number"
                  min="0"
                  step="any"
                  required
                  value={qtyText}
                  onChange={(e) => setQtyText(e.target.value)}
                  className={cx(inputCls, sellOvershoot && 'border-up')}
                />
              </Field>
              {pendingRedemption && dateText === today && (
                <button
                  type="button"
                  className={btnGhostCls}
                  disabled={availableShares <= 1e-8}
                  onClick={() => setQtyText(String(availableShares))}
                >
                  全部可卖份额
                </button>
              )}
            </div>
            {pendingRedemption && (
              <p className="mt-1 text-[13px] text-ink-dim">当前可卖 <span className="num">{fmtQty(availableShares)} 份</span></p>
            )}
            {type === 'SELL' && !pendingRedemption && holding != null && (
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[12px] text-ink-dim">
                <span>可卖 <span className="num text-ink">{fmtQty(availableShares)}</span></span>
                {availableShares > 1e-8 && (
                  <>
                    {([['1/4', 0.25], ['1/2', 0.5], ['全部', 1]] as const).map(([label, ratio]) => (
                      <button
                        key={label}
                        type="button"
                        onClick={() => {
                          const raw = ratio === 1 ? availableShares : Number((availableShares * ratio).toFixed(4))
                          setQtyText(String(raw))
                        }}
                        className="rounded border border-line bg-panel2 px-2 py-0.5 text-[12px] text-ink-dim transition-colors hover:border-accent hover:text-accent"
                      >
                        {label}
                      </button>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>
        )}
        {NEEDS_PRICE.includes(type) && !pendingRedemption && !(isFund && type === 'BUY' && fundMode === 'amount') && (
          <Field label={isFund ? '净值' : '单价'} fieldKey="price" error={fieldErrors?.price}>
            <input
              name="price"
              type="number"
              min="0"
              step="any"
              required
              value={priceText}
              onChange={(e) => setPriceText(e.target.value)}
              className={inputCls}
            />
          </Field>
        )}
        {!pendingRedemption && <Field
          label={
            type === 'VALUATION' ? '估值总额'
              : isFund && type === 'BUY' && fundMode === 'amount' ? '申购金额（不含手续费）'
                : type === 'BUY' || type === 'SELL' ? '成交金额（不含手续费，可留空）'
                  : '金额'
          }
          className={layout === 'compact' && !NEEDS_QTY.includes(type) ? 'col-span-2' : undefined}
          fieldKey="amount"
          error={fieldErrors?.amount}
        >
          <input
            name="amount"
            type="number"
            min="0"
            step="any"
            value={amountText}
            onChange={(e) => setAmountText(e.target.value)}
            className={inputCls}
            required={!NEEDS_PRICE.includes(type) || (isFund && type === 'BUY' && fundMode === 'amount')}
          />
        </Field>}
        {!pendingRedemption && <Field label="手续费" fieldKey="fee" error={fieldErrors?.fee}>
          <input name="fee" type="number" min="0" step="any" value={feeText} onChange={(e) => setFeeText(e.target.value)} className={inputCls} />
        </Field>}
          </div>

          {!pendingRedemption && (type === 'BUY' || type === 'SELL') && (
            <div className="mt-3 text-[13px] text-ink-dim" aria-label="收付金额预览" aria-live="polite">
              <p className="text-ink-faint">{isFund && type === 'BUY' && fundMode === 'amount' ? '申购金额不含手续费，手续费单独填写。' : '金额不含手续费；留空按数量 × 单价计算。'}</p>
              {paymentPreview && (
                <p className="mt-1" data-testid="transaction-payment-preview">
                  {isFund && type === 'BUY' && fundMode === 'amount' ? '申购金额' : '成交金额'} <span className="num">{fmtMoney(tradeAmount!, selectedAsset?.currency ?? 'CNY')}</span>
                  <span className="mx-2">·</span>手续费 <span className="num">{fmtMoney(fee!, selectedAsset?.currency ?? 'CNY')}</span>
                  <span className="mx-2">·</span>{paymentPreview.label} <span className="num text-ink">{fmtMoney(paymentPreview.amount, selectedAsset?.currency ?? 'CNY')}</span>
                </p>
              )}
            </div>
          )}

          {/* 基金卖出：预计到账日（赎回在途） */}
          {isFundRedemption && (!pendingRedemption || settle) && (
            <Field label="预计到账日" className="tx-form-settle-date" fieldKey="settlementDate" error={fieldErrors?.settlementDate}>
              <input
                type="date"
                value={effectiveSettleDateText}
                onChange={(e) => { setSettleDateText(e.target.value); setSettleTouched(true) }}
                className={inputCls}
              />
            </Field>
          )}
        </div>

        {/* 基金确认预览 */}
        {fundPreview && (
          <aside className="tx-form-preview" aria-label="基金确认摘要">
            <div className="tx-form-preview-head">
              <strong>确认摘要</strong>
            </div>
          {isFundPurchase && fundQuoteState === 'loading' && <p className="text-ink-faint">正在获取对应净值…</p>}
          {isFundPurchase && fundQuoteState === 'error' && (
            <p className="text-amber">净值尚未取得；可先按金额写入账本，份额保持待确认。</p>
          )}
          {purchaseSuspended && (
            <p className="text-down">该日期处于暂停申购窗口，普通申购不能写入账本。</p>
          )}
          {navDate && (
            <p className="text-ink-dim">
              成交净值日 <span className="num text-ink">{fundNavLabel}</span>
              <span className="text-ink-faint">
                {' '}· {beforeCutoff ? '15:00 前 · 按当日净值' : '15:00 后 · 按次一交易日净值'}
              </span>
            </p>
          )}
          {qdii && confirmationDate && (
            <p className="mt-1 text-ink-dim">
              预计确认日 <span className="num text-ink">{fmtDate(confirmationDate)}</span>
              <span className="text-ink-faint"> · QDII · T+2 确认</span>
            </p>
          )}
          {isFundPurchase && fundQuote && (
            <p className="mt-1 text-ink-dim">
              净值 <span className="num text-ink">{fmtPrice(fundQuote.price)}</span>
              <span className="text-ink-faint">
                {' '}· {fundQuote.source === 'OFFICIAL' ? '官方净值' : '盘中估算'}
                {fundQuote.confidencePct != null && fundQuote.confidencePct < 50 ? `（置信度 ${Math.round(fundQuote.confidencePct)}%，低置信）` : ''}
              </span>
            </p>
          )}
          {type === 'BUY' && fundMode === 'amount' && estimatedShareQty != null && estimatedShareQty > 0 && (
            <p className="mt-1 text-ink-dim">
              参考份额 <span className="num text-accent">{fmtQty(estimatedShareQty)} 份</span>
              <span className="text-ink-faint"> · 仅供预览，核对平台份额后才写入持仓</span>
            </p>
          )}
          {type === 'BUY' && fundMode === 'amount' && fundQuoteState === 'error' && amount != null && amount > 0 && (
            <p className="mt-1 text-ink-dim">
              申购待确认 <span className="num text-amber">{amount.toFixed(2)}</span>
              <span className="text-ink-faint"> · 官方净值到达后再折算份额</span>
            </p>
          )}
          {type === 'BUY' && fundPolicy && (
            <div className="mt-3 border-t border-line pt-3 text-[12px] text-ink-dim">
              <span>规则来源 {fundPolicy.sourceName}</span>
              <span className="text-ink-faint"> · 申购费率 {(fundPolicy.purchaseFeeRate * 100).toFixed(3).replace(/0+$/, '').replace(/\.$/, '')}%</span>
              {purchaseFeeEstimate > 0 && (
                <button type="button" onClick={() => setFeeText(String(purchaseFeeEstimate))} className="ml-3 text-accent">采用参考费用 {purchaseFeeEstimate.toFixed(2)}</button>
              )}
            </div>
          )}
          {pendingRedemption && (
            <p className="mt-1 text-ink-dim">登记后冻结可卖份额。净值公布后去「基金确认」核对。</p>
          )}
          {type === 'SELL' && (
            <>
              {paymentPreview && paymentPreview.amount > 0 && (
                <p className="mt-1 text-ink-dim">
                  卖出净额 <span className="num text-accent">{fmtMoney(paymentPreview.amount, selectedAsset?.currency ?? 'CNY')}</span>
                  {settle && effectiveSettleDateText && <span className="text-ink-faint"> · {effectiveSettleDateText} 到账前计入在途资金</span>}
                </p>
              )}
              {sellOvershoot && (
                <p className="mt-1 text-danger">超出可卖份额（{fmtQty(holding!.availableQty)} 份）</p>
              )}
            </>
          )}
          </aside>
        )}
      </div>

      <Field label="备注" className="tx-form-note" fieldKey="note" error={fieldErrors?.note}>
        <input name="note" defaultValue={prefill?.note ?? ''} className={inputCls} placeholder="可选" />
      </Field>
      <div className="tx-form-footer">
        <div className="tx-form-feedback">
          {!isLongTermAsset && ['BUY', 'SELL', 'DIVIDEND', 'INTEREST', 'FEE'].includes(type) && (
            <label className="tx-form-settlement flex min-h-11 items-center gap-2 text-[13px] text-ink-dim">
              <input
                type="checkbox"
                checked={settle}
                disabled={!selectedAccount?.settlementAccountName}
                onChange={(e) => setSettle(e.target.checked)}
                className="accent-[#79bfff] disabled:opacity-40"
              />
              {selectedAccount?.settlementAccountName
                ? `现金联动结算至 ${selectedAccount.settlementAccountName}`
                : '未配置资金账户，本次事件不自动变动现金'}
            </label>
          )}
          {!isLongTermAsset && routesCash && (
            <p className="tx-form-route text-[13px] text-ink-dim">
              该现金流水将自动归入 {selectedAccount.settlementAccountName}，不在 {selectedAccount.name} 中重复形成现金持仓。
            </p>
          )}
          <div className="tx-form-message"><FormMsg msg={msg} /></div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-[13px] text-ink-dim">
            <input
              type="checkbox"
              checked={continueEntry}
              onChange={(e) => setContinueEntry(e.target.checked)}
              className="accent-[#79bfff]"
            />
            连续录入
          </label>
          <button type="submit" disabled={pending || sellOvershoot || purchaseSuspended} className={cx(btnCls, 'tx-form-submit')}>
            {pending ? '写入中…' : pendingRedemption ? '登记赎回' : isLongTermAsset ? '保存长期资产记录' : '写入账本'}
          </button>
        </div>
      </div>
    </form>
  )
}
