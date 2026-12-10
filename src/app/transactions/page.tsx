// 流水页：唯一事实源的浏览、筛选与单笔录入；CSV 批量导入在独立记录工作区。
import Link from 'next/link'
import type { Prisma } from '@prisma/client'
import { getSession } from '@/lib/session'
import { prisma } from '@/lib/db'
import { scopedDb } from '@/lib/scoped'
import { Empty, PageHeader, Panel, SetupScreen, Tag, ReadOnlyNotice } from '@/components/ui/ui'
import { TxForm } from '@/components/transactions/tx-form'
import { HashOpenDetails } from '@/components/ui/hash-open-details'
import { foldTransactions, holdingsIndex } from '@/lib/engine/ledger'
import { TxFilters } from '@/components/transactions/tx-filters'
import { ReverseButton } from '@/components/transactions/reverse-button'
import { TxRowActions } from '@/components/transactions/tx-row-actions'
import { TxSortSelect } from '@/components/transactions/tx-sort-select'
import { DEFAULT_TX_SORT, parseTxSort, txAriaSort } from '@/lib/engine/tx-sort'
import { TX_TYPE_LABEL } from '@/lib/labels'
import { cx, fmtCNY, fmtDate, fmtDateTime, fmtMoney, fmtQty } from '@/lib/format'
import type { TxType } from '@/lib/engine/types'
import { TableScroll } from '@/components/ui/table-scroll'
import { dateKeyAt } from '@/lib/engine/watch-market'
import { settlementStatus } from '@/lib/engine/settlement-status'
import { RecordDomainNav } from '@/components/layout/record-domain-nav'
import { TransactionAmountCells, TransactionAmountHeaders } from '@/components/transactions/transaction-amounts'
import { foldSettlementLegs } from '@/lib/engine/tx-folding'

export const dynamic = 'force-dynamic'

const TONE_BY_TYPE: Partial<Record<TxType, 'up' | 'down' | 'accent' | 'info' | 'amber'>> = {
  BUY: 'up',
  SELL: 'down',
  DIVIDEND: 'accent',
  INTEREST: 'accent',
  VALUATION: 'info',
}

const PAGE_SIZES = [25, 50, 100] as const

export default async function TransactionsPage({
  searchParams,
}: {
  searchParams: Promise<{ account?: string; type?: string; q?: string; from?: string; to?: string; page?: string; size?: string; batch?: string; history?: string; sort?: string; date?: string; mode?: string }>
}) {
  const sp = await searchParams
  const ctx = await getSession()
  if (!ctx) return <SetupScreen />
  const canWrite = ctx.role !== 'VIEWER'
  const db = scopedDb(prisma, ctx)

  const [accounts, assets] = await Promise.all([
    db.account.findMany({ include: { settlementAccount: true } }),
    db.asset.findMany({ where: { cls: { not: 'HUAWEI_STOCK' } }, include: { fundTradePolicy: true } }),
  ])
  // 卖出自动关联：折叠全量账本得到各 (账户 × 资产) 的当前/可用份额（不拉行情，纯账本回放）
  const allTxs = await db.transaction.findMany({ orderBy: [{ occurredAt: 'asc' }, { createdAt: 'asc' }] })
  const assetClsById = new Map(assets.map((a) => [a.id, a.cls]))
  const assetCcyById = new Map(assets.map((a) => [a.id, a.currency]))
  const holdings = holdingsIndex(foldTransactions(
    allTxs
      .filter((t) => assetClsById.has(t.assetId))
      .map((t) => ({
        accountId: t.accountId,
        assetId: t.assetId,
        type: t.type,
        quantity: t.quantity == null ? null : Number(t.quantity),
        price: t.price == null ? null : Number(t.price),
        amount: Number(t.amount),
        fee: Number(t.fee),
        occurredAt: t.occurredAt,
        navDate: t.navDate,
        assetClass: assetClsById.get(t.assetId)!,
        internal: t.internal,
        voidedAt: t.voidedAt,
        currency: assetCcyById.get(t.assetId),
      })),
  ))
  const showHistory = sp.history === 'all' || sp.type === 'REVERSAL'
  const todayKey = dateKeyAt(new Date())
  const requestedDate = sp.date && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) ? sp.date : ''
  const requestedDateValue = requestedDate ? new Date(`${requestedDate}T12:00:00`) : null
  const selectedDate = requestedDateValue && !Number.isNaN(requestedDateValue.getTime()) && dateKeyAt(requestedDateValue) === requestedDate
    ? requestedDate
    : ''
  const selectedDateStart = selectedDate ? new Date(`${selectedDate}T00:00:00`) : null
  const selectedDateEnd = selectedDate ? new Date(`${selectedDate}T23:59:59.999`) : null
  const fromDate = !selectedDate && sp.from && /^\d{4}-\d{2}-\d{2}$/.test(sp.from) ? sp.from : ''
  const toDate = !selectedDate && sp.to && /^\d{4}-\d{2}-\d{2}$/.test(sp.to) ? sp.to : ''
  const keyword = (sp.q ?? '').trim()
  const occurredAtFilter: Prisma.DateTimeFilter | undefined = selectedDateStart && selectedDateEnd
    ? { gte: selectedDateStart, lte: selectedDateEnd }
    : fromDate || toDate
      ? {
          ...(fromDate ? { gte: new Date(`${fromDate}T00:00:00`) } : {}),
          ...(toDate ? { lte: new Date(`${toDate}T23:59:59.999`) } : {}),
        }
      : undefined
  const baseWhere: Prisma.TransactionWhereInput = {
    asset: { cls: { not: 'HUAWEI_STOCK' as const } },
    ...(sp.account ? { accountId: sp.account } : {}),
    ...(sp.batch ? { importBatchId: sp.batch } : {}),
    ...(occurredAtFilter ? { occurredAt: occurredAtFilter } : {}),
    ...(keyword
      ? {
          OR: [
            { asset: { name: { contains: keyword } } },
            { asset: { symbol: { contains: keyword } } },
            { note: { contains: keyword } },
          ],
        }
      : {}),
  }
  const where: Prisma.TransactionWhereInput = {
    ...baseWhere,
    ...(sp.type ? { type: sp.type as TxType } : showHistory ? {} : { type: { not: 'REVERSAL' } }),
    ...(showHistory ? {} : { voidedAt: null }),
  }
  // 服务端排序（URL 参数驱动）：净值日为空的行在 SQLite 下会排在最前（asc）或最后（desc）
  const activeSort = parseTxSort(sp.sort)
  const txOrderBy = activeSort === 'date-asc'
    ? [{ occurredAt: 'asc' as const }, { createdAt: 'asc' as const }]
    : activeSort === 'navDate-desc'
      ? [{ navDate: 'desc' as const }, { occurredAt: 'desc' as const }]
      : activeSort === 'navDate-asc'
        ? [{ navDate: 'asc' as const }, { occurredAt: 'asc' as const }]
        : [{ occurredAt: 'desc' as const }, { createdAt: 'desc' as const }]
  const page = Math.max(1, Number.parseInt(sp.page ?? '1', 10) || 1)
  const requestedSize = Number(sp.size)
  const pageSize = PAGE_SIZES.find((size) => size === requestedSize) ?? 50
  const [txs, total, hiddenHistoryCount] = await Promise.all([
    db.transaction.findMany({
      where,
      include: { account: true, asset: true },
      orderBy: txOrderBy,
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    db.transaction.count({ where }),
    showHistory
      ? Promise.resolve(0)
      : db.transaction.count({
        where: {
          ...baseWhere,
          ...(sp.type
            ? { type: sp.type as TxType, voidedAt: { not: null } }
            : { OR: [{ voidedAt: { not: null } }, { type: 'REVERSAL' }] }),
        },
      }),
  ])
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  const filterParams = new URLSearchParams()
  if (sp.account) filterParams.set('account', sp.account)
  if (sp.type) filterParams.set('type', sp.type)
  if (keyword) filterParams.set('q', keyword)
  if (fromDate) filterParams.set('from', fromDate)
  if (toDate) filterParams.set('to', toDate)
  if (sp.batch) filterParams.set('batch', sp.batch)
  if (selectedDate) filterParams.set('date', selectedDate)
  if (pageSize !== 50) filterParams.set('size', String(pageSize))
  if (showHistory) filterParams.set('history', 'all')
  if (activeSort !== DEFAULT_TX_SORT) filterParams.set('sort', activeSort)
  const foldedMode = sp.mode !== 'raw' && !showHistory
  if (sp.mode === 'raw') filterParams.set('mode', 'raw')
  const modeHref = (nextMode: 'grouped' | 'raw') => {
    const params = new URLSearchParams(filterParams)
    if (nextMode === 'raw') params.set('mode', 'raw')
    else params.delete('mode')
    const qs = params.toString()
    return qs ? `/transactions?${qs}` : '/transactions'
  }
  const { visibleRows, foldedByParent, foldedCount } = foldSettlementLegs(txs, foldedMode)
  const pageHref = (target: number) => {
    const params = new URLSearchParams(filterParams)
    if (target > 1) params.set('page', String(target))
    const qs = params.toString()
    return qs ? `/transactions?${qs}` : '/transactions'
  }

  return (
    <div className="page-shell">
      <PageHeader
        title="交易流水"
        description="浏览、筛选和录入账本事实；冲正记录保留在变更历史。"
        right={(
          <div className="flex flex-wrap items-center gap-3">
            <div><div className="text-[14px] text-ink-faint">{showHistory ? '含历史记录' : '有效流水'}</div><div className="num mt-2 text-[28px] text-ink">{total}</div></div>
            <Link href="/fund-confirmations" className="inline-flex min-h-11 shrink-0 items-center text-[14px] whitespace-nowrap text-amber">基金确认 →</Link>
            <details className="ledger-operations">
              <summary>更多流水操作</summary>
              <nav aria-label="流水专项操作">
                <Link href="/transactions/imports">导入与批次核对</Link>
                <Link href="/corporate-actions">公司行动</Link>
                <Link href="/fund-operations">基金规则</Link>
              </nav>
            </details>
            {canWrite && <a href="#new-entry" className="inline-flex min-h-11 shrink-0 items-center rounded-lg bg-accent px-5 text-[14px] font-medium whitespace-nowrap text-bg">新增流水</a>}
          </div>
        )}
      />

      <RecordDomainNav active="transactions" />

      {!canWrite && <ReadOnlyNotice what="可以查看、筛选与导出流水，但不能录入、导入或冲正" />}
      {canWrite && (
        <HashOpenDetails
          id="new-entry"
          className="ledger-entry-workspace"
          summary={<><span>录入流水</span><small>登记一笔真实交易或资金变化</small></>}
        >
          <div className="ledger-entry-single p-4">
            <Panel title="录入流水">
              <TxForm
                initialAccountId={sp.account}
                holdings={holdings}
                accounts={accounts.map((a) => ({
                  id: a.id,
                  name: a.name,
                  currency: a.currency,
                  settlementAccountId: a.settlementAccountId,
                  settlementAccountName: a.settlementAccount?.name ?? null,
                }))}
                assets={assets.map((a) => ({
                  id: a.id,
                  symbol: a.symbol,
                  name: a.name,
                  cls: a.cls,
                  currency: a.currency,
                  fundPolicy: a.fundTradePolicy ? {
                    purchaseFeeRate: a.fundTradePolicy.purchaseFeeRate,
                    redemptionFeeRules: a.fundTradePolicy.redemptionFeeRules,
                    purchaseSuspendedFrom: a.fundTradePolicy.purchaseSuspendedFrom?.toISOString() ?? null,
                    purchaseSuspendedUntil: a.fundTradePolicy.purchaseSuspendedUntil?.toISOString() ?? null,
                    sourceName: a.fundTradePolicy.sourceName,
                  } : null,
                }))}
              />
            </Panel>
          </div>
        </HashOpenDetails>
      )}

      {/* 流水表 */}
      <Panel
        title="交易流水"
        bodyClassName="p-0"
        right={(
          <div className="flex flex-wrap items-center gap-3">
            {!showHistory && (
              <div className="overview-curve-tabs" role="group" aria-label="流水展示模式">
                <Link href={modeHref('grouped')} aria-current={foldedMode ? 'page' : undefined}>
                  复合视图
                </Link>
                <Link href={modeHref('raw')} aria-current={!foldedMode ? 'page' : undefined}>
                  原始双腿
                </Link>
              </div>
            )}
            <span className="num text-[12px] text-ink-faint">{total > 0 ? `第 ${(page - 1) * pageSize + 1}–${Math.min(page * pageSize, total)} 条 / 共 ${total} 条` : '共 0 条'}</span>
          </div>
        )}
      >
        {/* 筛选 */}
        <TxFilters
          accounts={accounts.map((a) => ({ id: a.id, name: a.name }))}
          types={Object.entries(TX_TYPE_LABEL)}
          account={sp.account ?? ''}
          type={sp.type ?? ''}
          q={keyword}
          from={fromDate}
          to={toDate}
          showHistory={showHistory}
          hiddenHistoryCount={hiddenHistoryCount}
          pageSize={pageSize}
          batch={sp.batch ?? ''}
          date={selectedDate}
        />

        {txs.length === 0 ? (
          total > 0 ? (
            <Empty action={{ href: pageHref(totalPages), label: '回到末页' }}>这一页没有流水</Empty>
          ) : (
            <Empty
              action={sp.account || sp.type || keyword || fromDate || toDate || selectedDate
                ? { href: '/transactions', label: '清除筛选' }
                : canWrite ? { href: '#new-entry', label: '录入第一笔流水' } : undefined}
            >
              {sp.account || sp.type || keyword || fromDate || toDate || selectedDate ? '无匹配流水' : showHistory ? '暂无流水' : '暂无有效流水'}
            </Empty>
          )
        ) : (
          <TableScroll label="交易流水表">
          <table className="tx-table w-full text-[13px] whitespace-nowrap">
            <caption className="sr-only">交易流水表：日期、类型、资产、账户、数量、单价、流水金额、手续费、含费收付、净值日、结算日与操作</caption>
            <thead>
              <tr className="border-b border-line text-left text-[12px] tracking-wider text-ink-faint">
                <th scope="col" className="px-4 py-2.5 font-normal" aria-sort={txAriaSort(activeSort, 'date')}>
                  <div className="flex items-center gap-2">
                    <span>日期</span>
                    <TxSortSelect value={activeSort} />
                  </div>
                </th>
                <th scope="col" className="px-2 py-2.5 font-normal">类型</th>
                <th scope="col" className="px-2 py-2.5 font-normal">资产</th>
                <th scope="col" className="px-2 py-2.5 font-normal">账户</th>
                <th scope="col" className="px-2 py-2.5 text-right font-normal">数量</th>
                <th scope="col" className="px-2 py-2.5 text-right font-normal">单价</th>
                <TransactionAmountHeaders />
                <th scope="col" className="px-2 py-2.5 text-right font-normal" aria-sort={txAriaSort(activeSort, 'navDate')}>净值日</th>
                <th scope="col" className="px-2 py-2.5 text-right font-normal">结算日</th>
                <th scope="col" className="px-2 py-2.5 text-right font-normal">备注</th>
                <th scope="col" className="px-4 py-2.5 text-right font-normal">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line/60">
              {visibleRows.map((t) => {
                const pendingRedemption = t.type === 'SELL' && t.navSource === 'PENDING'
                const settlement = settlementStatus(t.settlementDate, todayKey)
                const foldedLegs = foldedByParent.get(t.id) ?? []
                return (
                <tr
                  key={t.id}
                  title={t.voidedAt ? `该流水已于 ${fmtDateTime(t.voidedAt)} 冲正作废` : undefined}
                  className={cx('transition-colors hover:bg-panel2/50', t.voidedAt && 'bg-danger/[0.05] [&>td]:text-ink-dim')}
                >
                  <td className="num px-4 py-2 text-ink-dim">{fmtDate(t.occurredAt)}</td>
                  <td className="px-2 py-2">
                    <Tag tone={TONE_BY_TYPE[t.type] ?? 'dim'}>{TX_TYPE_LABEL[t.type]}</Tag>
                    {t.internal && <span className="ml-1 text-[12px] text-ink-faint">结算</span>}
                    {t.navSource === 'PENDING' && !t.voidedAt && <span className="ml-1 text-[12px] text-amber">{pendingRedemption ? '净值待确认' : '份额待确认'}</span>}
                    {t.voidedAt && <span className="ml-1"><Tag tone="danger">已作废</Tag></span>}
                  </td>
                  <td className="max-w-[180px] truncate px-2 py-2 text-ink">
                    {t.asset.name}
                    <span className="num ml-1 text-[12px] text-ink-faint">{t.asset.symbol}</span>
                  </td>
                  <td className="px-2 py-2 text-ink-dim">
                    <div>{t.account.name}</div>
                    {foldedLegs.length > 0 && (
                      <details className="tx-folded-legs">
                        <summary>
                          ← {foldedLegs.map((leg) => leg.account.name).join(' / ')} · 结算腿
                        </summary>
                        <ul>
                          {foldedLegs.map((leg) => (
                            <li key={leg.id}>
                              <span>{TX_TYPE_LABEL[leg.type]} {leg.asset.name}（{leg.account.name}）</span>
                              <span className="num">{fmtMoney(Number(leg.amount), leg.asset.currency)}</span>
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </td>
                  <td className="num px-2 py-2 text-right text-ink-dim">{t.quantity != null ? fmtQty(Number(t.quantity)) : '—'}</td>
                  <td className="num px-2 py-2 text-right text-ink-dim">{t.price != null ? fmtMoney(Number(t.price), t.asset.currency) : '—'}</td>
                  <TransactionAmountCells
                    type={t.type}
                    amount={Number(t.amount)}
                    fee={Number(t.fee)}
                    voidedAt={t.voidedAt}
                    navSource={t.navSource}
                    currency={t.asset.currency}
                    amountClassName={
                      t.type === 'DIVIDEND' || t.type === 'DEPOSIT' || t.type === 'INTEREST'
                        ? 'text-up'
                        : t.type === 'WITHDRAW' || t.type === 'FEE'
                          ? 'text-down'
                          : 'text-ink'
                    }
                  />
                  <td className="num px-2 py-2 text-right text-[13px] text-ink-dim" title="份额对应的净值日期（场外基金按 15:00 前后取当日或下一交易日）">
                    {t.navDate ? fmtDate(t.navDate) : '—'}
                  </td>
                  <td className="num px-2 py-2 text-right text-[13px] text-ink-dim" title="资金到账日（申购/赎回的 T+N）；未到账即为在途">
                    {t.settlementDate ? (
                      // 在途语义：到账日未到且未作废时明确标出「在途 N 天」，而不是只给一个日期
                      t.voidedAt || pendingRedemption ? (
                        fmtDate(t.settlementDate)
                      ) : settlement.state === 'IN_TRANSIT' ? (
                        <span className="inline-flex items-center gap-1.5">
                          {fmtDate(t.settlementDate)}
                          <Tag tone="info">在途 {settlement.days} 天</Tag>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5">
                          {fmtDate(t.settlementDate)}
                          <span className="text-ink-faint">已到账</span>
                        </span>
                      )
                    ) : '—'}
                  </td>
                  <td className="max-w-[120px] truncate px-2 py-2 text-right text-[13px] text-ink-faint">{t.note ?? ''}</td>
                  <td className="px-4 py-2 text-right">
                    {t.voidedAt ? (
                      <span className="text-[12px] text-ink-dim">已冲正 · {fmtDateTime(t.voidedAt)}</span>
                    ) : (
                      canWrite &&
                      t.type !== 'REVERSAL' && (
                        <span className="inline-flex items-center gap-2.5">
                          {!t.internal && (
                            <TxRowActions
                              id={t.id}
                              label={`${TX_TYPE_LABEL[t.type]} ${pendingRedemption ? `${fmtQty(Number(t.quantity))} 份` : fmtCNY(Number(t.amount))}`}
                              accountId={t.accountId}
                              assetId={t.assetId}
                              type={t.type as TxType}
                              date={fmtDate(t.occurredAt)}
                              quantity={t.quantity != null ? String(Number(t.quantity)) : ''}
                              price={t.price != null ? String(Number(t.price)) : ''}
                              amount={String(Number(t.amount))}
                              fee={String(Number(t.fee))}
                              note={t.note ?? ''}
                            />
                          )}
                          <ReverseButton id={t.id} label={`${TX_TYPE_LABEL[t.type]} ${pendingRedemption ? `${fmtQty(Number(t.quantity))} 份` : fmtCNY(Number(t.amount))}`} />
                          {t.asset.cls === 'FUND'
                            && (t.type === 'BUY' || t.type === 'SELL')
                            && (t.navSource === 'ESTIMATE' || t.navSource === 'PENDING')
                            && t.navDate
                            && <Link href={`/fund-confirmations?transaction=${t.id}`} className="text-[13px] text-accent transition-colors hover:text-ink">{t.type === 'SELL' ? '核对净值' : '核对份额'}</Link>}
                        </span>
                      )
                    )}
                  </td>
                </tr>
                )
              })}
            </tbody>
          </table>
          </TableScroll>
        )}
        {(total > pageSize || page > 1) && (
          <div className="flex items-center justify-between gap-4 border-t border-line px-4 py-3 text-[13px]">
            {page > 1 ? (
              <Link href={pageHref(page - 1)} className="text-ink-dim transition-colors hover:text-accent">← 上一页</Link>
            ) : (
              <span aria-disabled="true" className="text-ink-faint/50">← 上一页</span>
            )}
            <span className="num text-ink-faint">第 {page} / {totalPages} 页</span>
            {page < totalPages ? (
              <Link href={pageHref(page + 1)} className="text-ink-dim transition-colors hover:text-accent">下一页 →</Link>
            ) : (
              <span aria-disabled="true" className="text-ink-faint/50">下一页 →</span>
            )}
          </div>
        )}
      </Panel>

    </div>
  )
}
