'use client'

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { TxForm, type HoldingInfo, type TxFormPrefill } from '@/components/transactions/tx-form'
import { cx } from '@/lib/format'

interface QuickEntryOptions extends TxFormPrefill {
  title?: string
}

interface QuickEntryContextData {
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
  holdings: Record<string, HoldingInfo>
}

interface QuickEntryContextValue {
  canWrite: boolean
  openQuickEntry: (options?: QuickEntryOptions) => void
  closeQuickEntry: () => void
}

const QuickEntryContext = createContext<QuickEntryContextValue>({
  canWrite: false,
  openQuickEntry: () => {},
  closeQuickEntry: () => {},
})

export function useQuickEntry() {
  return useContext(QuickEntryContext)
}

export function QuickEntryButton({
  prefill,
  title,
  label = '记一笔',
  className,
}: {
  prefill?: TxFormPrefill
  title?: string
  label?: string
  className?: string
}) {
  const { canWrite, openQuickEntry } = useQuickEntry()
  if (!canWrite) return null
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation()
        openQuickEntry({ ...prefill, title })
      }}
      className={cx(
        'inline-flex items-center rounded border border-line bg-panel2 px-2 py-1 text-[12px] text-ink-dim transition-colors hover:border-accent hover:text-accent',
        className,
      )}
    >
      {label}
    </button>
  )
}

export function QuickEntryProvider({
  canWrite,
  children,
}: {
  canWrite: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const [options, setOptions] = useState<QuickEntryOptions | undefined>(undefined)
  const [instanceKey, setInstanceKey] = useState(0)
  const [data, setData] = useState<QuickEntryContextData | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const loadContext = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/quick-entry-context', { cache: 'no-store' })
      if (!res.ok) throw new Error('无法加载账户与资产数据')
      const json = (await res.json()) as QuickEntryContextData
      setData(json)
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载失败，请重试')
    } finally {
      setLoading(false)
    }
  }, [])

  const openQuickEntry = useCallback((next?: QuickEntryOptions) => {
    if (!canWrite) return
    setOptions(next)
    setInstanceKey((k) => k + 1)
    setOpen(true)
    void loadContext()
  }, [canWrite, loadContext])

  const closeQuickEntry = useCallback(() => {
    setOpen(false)
  }, [])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open])

  return (
    <QuickEntryContext.Provider value={{ canWrite, openQuickEntry, closeQuickEntry }}>
      {children}
      {open && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[1px]"
          role="dialog"
          aria-modal="true"
          aria-label={options?.title ?? '快捷录入流水'}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setOpen(false)
          }}
        >
          <div className="flex h-full w-full max-w-[540px] flex-col border-l border-line bg-panel shadow-2xl">
            <header className="flex items-center justify-between border-b border-line px-5 py-3.5">
              <div>
                <h2 className="text-[16px] font-semibold text-ink">{options?.title ?? '快捷录入流水'}</h2>
                <p className="text-[12px] text-ink-faint">写入后自动刷新当前视图</p>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="关闭记账抽屉"
                className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-line text-[18px] text-ink-dim hover:text-ink"
              >
                ×
              </button>
            </header>
            <div className="flex-1 overflow-y-auto p-5">
              {loading && !data && <p className="text-[13px] text-ink-faint">正在加载账户与持仓…</p>}
              {error && (
                <div className="rounded border border-danger/40 bg-danger/10 p-3 text-[13px] text-danger">
                  {error}
                </div>
              )}
              {data && (
                <TxForm
                  key={instanceKey}
                  accounts={data.accounts}
                  assets={data.assets}
                  holdings={data.holdings}
                  prefill={options}
                  onSuccess={() => setOpen(false)}
                />
              )}
            </div>
          </div>
        </div>
      )}
    </QuickEntryContext.Provider>
  )
}
