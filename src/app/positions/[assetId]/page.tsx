// 资产详情：实时行情 / 价格走势 / 持仓摘要 / 流水明细
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getSession } from '@/lib/session'
import { loadEngineState } from '@/lib/queries'
import { prisma } from '@/lib/db'
import { scopedDb } from '@/lib/scoped'
import { Empty, Panel, Tag } from '@/components/ui'
import { CandleChart, PriceLineChart, type TradeMarker } from '@/components/charts'
import { AssetHistory } from '@/components/asset-history'
import { AssetMetaForm } from '@/components/asset-meta-form'
import { ReverseButton } from '@/components/reverse-button'
import { historySmart } from '@/lib/market'
import { persistBars } from '@/lib/market/persist'
import { dailyCloses, PROVIDER_LABEL } from '@/lib/market/simulated'
import { parseSymbol } from '@/lib/market/symbols'
import { assetTracksGoldBenchmark, goldUsesMarketQuote, SGE_BENCHMARK_SYMBOL } from '@/lib/market/gold'
import { assessGoldGrams } from '@/lib/engine/gold-quantity'
import { GoldQuantityForm } from '@/components/gold-quantity-form'
import { strategyName } from '@/lib/engine/strategy-allocation'
import type { ValuedPosition } from '@/lib/engine/valuation'
import { TX_TYPE_LABEL, CURRENCY_LABEL } from '@/lib/labels'
import { cx, fmtCNY, fmtCNYExact, fmtDate, fmtDateTime, fmtMoney, fmtPct, fmtQty } from '@/lib/format'
import { C, CLASS_COLORS } from '@/lib/colors'
import { MarketSourceTag, PositionSourceTag } from '@/components/valuation-source'
import { TxForm } from '@/components/tx-form'
import { holdingsIndex } from '@/lib/engine/ledger'
import { isLongTermAssetClass } from '@/lib/asset-classification'
import { buildAssetPerformanceSeries } from '@/lib/engine/asset-performance'
import { dateKeyAt } from '@/lib/engine/watch-market'
import { tradingDayOf } from '@/lib/engine/trading-day'
import { loadTradingDayInputs } from '@/lib/services/trading-day-performance'
import { CollapsibleTable } from '@/components/collapsible-table'
import { BreadcrumbEntity } from '@/components/app-shell'
import { HashOpenDetails } from '@/components/hash-open-details'
import { TransactionAmountCells, TransactionAmountHeaders } from '@/components/transaction-amounts'

export const dynamic = 'force-dynamic'

export default async function AssetDetailPage({ params }: { params: Promise<{ assetId: string }> }) {
  const { assetId } = await params
  const ctx = await getSession()
  if (!ctx) return notFound()
  const db = scopedDb(prisma, ctx)

  const asset = await db.asset.findFirst({ where: { id: assetId }, include: { fundTradePolicy: true } })
  if (!asset) return notFound()
  const isLongTermAsset = isLongTermAssetClass(asset.cls)

  const [state, accounts, transactionCount] = await Promise.all([
    loadEngineState(ctx),
    db.account.findMany({ include: { settlementAccount: true }, orderBy: { createdAt: 'asc' } }),
    db.transaction.count({ where: { assetId: asset.id } }),
  ])
  const positions = state.valued.filter((v) => v.assetId === asset.id)

  // 跨账户汇总为单一视图（用于摘要）
  const combined: ValuedPosition | null =
    positions.length === 0
      ? null
      : positions.reduce(
          (acc, p) => ({
            ...acc,
            quantity: acc.quantity + p.quantity,
            availableQty: acc.availableQty + p.availableQty,
            vestedQty: acc.vestedQty + p.vestedQty,
            unvestedQty: acc.unvestedQty + p.unvestedQty,
            costBasis: acc.costBasis + p.costBasis,
            realizedPnl: acc.realizedPnl + p.realizedPnl,
            value: acc.value + p.value,
            investable: acc.investable + p.investable,
            costCny: acc.costCny + p.costCny,
            realizedCny: acc.realizedCny + p.realizedCny,
            unrealized: acc.unrealized + p.unrealized,
            lastValuationAt:
              p.lastValuationAt && (!acc.lastValuationAt || p.lastValuationAt > acc.lastValuationAt)
                ? p.lastValuationAt
                : acc.lastValuationAt,
          }),
        )
  if (combined) {
    combined.unrealizedPct = combined.costCny > 0 ? combined.unrealized / combined.costCny : null
  }

  // 实时行情（人民币口径）。有克数的可交易黄金按上金所 Au99.99，不因历史 manual 标记停在手工总市值。
  const isMarket = goldUsesMarketQuote(asset, combined?.quantity ?? 0)
    || (!asset.manual && asset.cls !== 'CASH' && asset.cls !== 'REAL_ESTATE' && asset.cls !== 'GOLD')
  const quote = isMarket ? (state.quotes.get(asset.symbol) ?? null) : null
  const historySymbol = assetTracksGoldBenchmark(asset) ? SGE_BENCHMARK_SYMBOL : asset.symbol
  const goldGrams = asset.cls === 'GOLD' ? assessGoldGrams(state.ledgerTxs, asset.id) : null

  // 价格走势（统一人民币口径）：
  // 真实市场标的 —— 实时链路拉取并自愈落库，失败再读 PriceBar 中的真实源数据；绝不展示模拟序列
  // 非交易所代码 —— 只有显式模拟链才使用确定性模拟序列
  let chartData: { date: string; close: number }[] = []
  let ohlcData: { date: string; open: number; close: number; high: number; low: number }[] = []
  let chartSource: string | null = null
  if (isMarket) {
    const assetLedger = state.ledgerTxs.filter((tx) => tx.assetId === asset.id && !tx.voidedAt)
    const earliest = assetLedger[0]?.occurredAt
    const from = new Date(Math.min(
      Date.now() - 800 * 86400000,
      earliest ? earliest.getTime() - 86400000 : Number.POSITIVE_INFINITY,
    ))
    const to = new Date()
    if (parseSymbol(historySymbol).market !== 'OTHER') {
      const live = await historySmart(historySymbol, from, to, { route: asset.cls === 'FUND' ? 'FUND' : 'EXCHANGE' })
      if (live.source !== PROVIDER_LABEL && live.bars.length > 0) {
        chartSource = live.source
        const visibleBars = live.bars.slice(-180)
        const hasOhlc = visibleBars.every((b) => b.open != null && b.high != null && b.low != null)
        if (hasOhlc) {
          ohlcData = visibleBars.map((b) => ({
            date: dateKeyAt(b.date),
            open: b.open!,
            close: b.close,
            high: b.high!,
            low: b.low!,
          }))
        } else {
          chartData = visibleBars.map((b) => ({ date: dateKeyAt(b.date), close: Math.round(b.close * 10000) / 10000 }))
        }
        await persistBars(prisma, historySymbol, live.bars, live.source) // 自愈落库，后续快照使用真实历史
      } else {
        const stored = await prisma.priceBar.findMany({
          where: { symbol: historySymbol, source: { not: PROVIDER_LABEL }, date: { gte: from } },
          orderBy: { date: 'asc' },
        })
        if (stored.length > 0) {
          chartSource = stored[0].source
          chartData = stored.slice(-180).map((b) => ({ date: dateKeyAt(b.date), close: Math.round(Number(b.close) * 10000) / 10000 }))
        }
      }
    } else {
      chartSource = PROVIDER_LABEL
      const simulatedBars = dailyCloses(asset.symbol, from, to)
      chartData = simulatedBars.slice(-180).map((b) => ({
        date: dateKeyAt(b.date),
        close: Math.round(b.close * 10000) / 10000,
      }))
    }
  }

  const now = new Date()
  const trading = await loadTradingDayInputs(state, now, asset.id)
  const assetHistory = buildAssetPerformanceSeries({
    asset,
    transactions: trading.ledger,
    prices: trading.navPoints(asset.symbol),
    to: now,
    currencyRate: (date) => trading.rateAt(asset.currency, date),
    currencyRateChanged: (date) => trading.fxChangedAt(asset.currency, date),
    basis: 'market',
  })

  const txs = await db.transaction.findMany({
    // 与流水页默认视图同一口径：冲正历史默认不入列表，需要时到流水页显式打开
    where: { assetId: asset.id, voidedAt: null, type: { not: 'REVERSAL' } },
    include: { account: true },
    orderBy: [{ occurredAt: 'desc' }, { createdAt: 'desc' }],
    take: 100,
  })
  const hiddenHistoryCount = await db.transaction.count({
    where: { assetId: asset.id, OR: [{ voidedAt: { not: null } }, { type: 'REVERSAL' }] },
  })

  // 买卖标记只落在对应市场交易日的实际行情上。
  const chartDates = new Set((ohlcData.length > 0 ? ohlcData : chartData).map((d) => d.date))
  const tradeMarkers: TradeMarker[] = (() => {
    const byDate = new Map<string, TradeMarker>()
    for (const t of txs) {
      if (t.type !== 'BUY' && t.type !== 'SELL') continue
      if (t.voidedAt || t.price == null) continue
      const date = tradingDayOf(t, asset)
      if (!chartDates.has(date)) continue
      if (!byDate.has(date)) {
        byDate.set(date, {
          date,
          price: Number(t.price),
          type: t.type as 'BUY' | 'SELL',
          qty: Number(t.quantity ?? 0),
          amount: Number(t.amount),
          note: t.note ?? undefined,
        })
      }
    }
    return [...byDate.values()]
  })()

  const weightBase = isLongTermAsset ? state.netWorth : state.metrics.portfolioValue
  const weight = combined && weightBase > 0 ? combined.value / weightBase : 0
  const averageCostCny = combined && combined.quantity > 0 ? combined.costCny / combined.quantity : null
  const accountById = new Map(accounts.map((account) => [account.id, account]))
  const initialAccountId = positions[0]?.accountId
    ?? accounts.find((account) => account.currency === asset.currency)?.id
  const compatibleAccounts = accounts.filter((account) => account.currency === asset.currency)

  return (
    <div className="page-shell asset-detail-shell">
      <BreadcrumbEntity name={asset.name} />
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <Link href={isLongTermAsset ? '/accounts?view=assets' : '/positions'} className="text-xs tracking-wide text-ink-faint transition-colors hover:text-info">
          ← {isLongTermAsset ? '返回长期资产目录' : '返回持仓'}
        </Link>
        <a href="#asset-history" className="inline-flex min-h-11 items-center text-sm text-info hover:underline">收益明细</a>
      </div>

      <section className={cx(
        'grid border-b border-line xl:items-end',
        ohlcData.length > 0 || chartData.length > 0
          ? 'gap-12 pb-12 xl:grid-cols-[0.55fr_1fr]'
          : 'gap-6 pb-8 xl:grid-cols-[1fr_0.7fr]',
      )}>
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="eyebrow">{isLongTermAsset ? '长期资产' : '资产详情'} · {asset.symbol}</span>
          </div>
          <h1 className="mt-5 text-4xl font-medium tracking-tight text-ink md:text-5xl">{asset.name}</h1>
          <div className="mt-7 flex flex-wrap items-center gap-2">
            {!isLongTermAsset && (
              <Link href={`/positions?group=${encodeURIComponent(strategyName(asset.strategyGroup))}`} className="text-sm text-accent">
                {strategyName(asset.strategyGroup)}
              </Link>
            )}
            <Tag tone={asset.currency === 'CNY' ? 'dim' : 'accent'}>{CURRENCY_LABEL[asset.currency] ?? asset.currency}</Tag>
          </div>
          <div className="mt-10">
            <div className="eyebrow">{quote ? '当前价格' : '持仓市值'}</div>
            <div className="hero-number mt-3">
              {quote ? fmtMoney(quote.price, asset.currency) : combined ? fmtCNYExact(combined.value) : '—'}
            </div>
            {quote && (
              <div className={cx('num mt-3 text-base', quote.changePct >= 0 ? 'text-up' : 'text-down')}>
                {fmtPct(quote.changePct, { sign: true })} 今日
              </div>
            )}
            <div className="mt-4 flex flex-wrap items-center gap-3 text-[13px] text-ink-faint">
              {combined ? (
                <PositionSourceTag
                  priceSource={combined.priceSource}
                  marketSource={quote?.source}
                  showProvider
                  confidencePct={quote?.confidencePct}
                />
              ) : isMarket ? (
                <MarketSourceTag source={quote?.source} showProvider />
              ) : asset.cls === 'CASH' ? (
                <PositionSourceTag priceSource="FACE" />
              ) : (
                <PositionSourceTag priceSource="MANUAL" />
              )}
              {quote && <span>数据时点 {fmtDateTime(quote.asOf)}</span>}
              {goldGrams && !goldGrams.reliable && (
                <GoldQuantityForm
                  assetId={asset.id}
                  suggestionGrams={goldGrams.suggestion?.grams ?? null}
                  canWrite={ctx.role !== 'VIEWER'}
                />
              )}
              {quote && asset.currency !== 'CNY' && <span>≈ {fmtCNY(quote.priceCny)}</span>}
            </div>
          </div>
        </div>

        <div>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 text-[12px] text-ink-faint">
            {chartSource && (
              <span className="flex items-center gap-2">
                <MarketSourceTag source={chartSource} showProvider />
                {ohlcData.length || chartData.length} 个交易日 · {asset.currency}
              </span>
            )}
          </div>
          {ohlcData.length > 0 ? (
            <CandleChart data={ohlcData} markers={tradeMarkers} />
          ) : chartData.length > 0 ? (
            <PriceLineChart data={chartData} color={C.info} markers={tradeMarkers} />
          ) : (
            <div className="flex min-h-32 items-center border-y border-line">
              <Empty>
                {asset.cls === 'CASH'
                  ? '现金资产无价格走势'
                  : asset.manual || asset.cls === 'REAL_ESTATE'
                    ? isLongTermAsset
                      ? '长期资产不接入行情，可在本页更新购股、分红和估值记录'
                      : '手动估值资产无行情序列，可在流水页录入估值'
                    : '暂无真实历史数据 — 等待自动刷新，或到数据健康中心完整补齐行情历史'}
              </Empty>
            </div>
          )}
          {tradeMarkers.length > 0 && (
            <div className="mt-2.5 flex flex-wrap items-center justify-center gap-x-5 gap-y-1 text-[12px] text-ink-faint">
              <span className="flex items-center gap-1.5">
                <i className="inline-block h-2 w-2 rounded-full" style={{ background: C.up }} />
                买入
              </span>
              <span className="flex items-center gap-1.5">
                <i className="inline-block h-2 w-2 rounded-full" style={{ background: C.down }} />
                卖出
              </span>
              <span>悬停圆点查看交易详情</span>
            </div>
          )}
        </div>
      </section>

      <section className="holding-overview" aria-labelledby="holding-overview-title">
        <header className="holding-overview-header">
          <div>
            <h2 id="holding-overview-title">{isLongTermAsset ? '长期资产概览' : '持仓概览'}</h2>
          </div>
          <span>{positions.length} 个账户持有 · 人民币口径</span>
        </header>

        {combined ? (
          <>
            <div className="holding-summary">
              <dl className="holding-facts">
                <div>
                  <dt>持有数量</dt>
                  <dd className="num">{fmtQty(combined.quantity)}</dd>
                  <small>{asset.symbol}</small>
                </div>
                <div>
                  <dt>人民币成本</dt>
                  <dd className="num">{fmtCNYExact(combined.costCny)}</dd>
                  <small>账本移动平均成本</small>
                </div>
                <div>
                  <dt>{isLongTermAsset ? '相对购股成本变化' : '未实现盈亏'}</dt>
                  <dd className={cx('num', combined.unrealized >= 0 ? 'text-up' : 'text-down')}>
                    {fmtCNYExact(combined.unrealized, { sign: true })}
                  </dd>
                  <small>{combined.unrealizedPct != null ? fmtPct(combined.unrealizedPct, { sign: true }) : '—'}</small>
                </div>
                <div>
                  <dt>{isLongTermAsset ? '净资产占比' : '组合占比'}</dt>
                  <dd className="num">{fmtPct(weight)}</dd>
                  <small>{isLongTermAsset ? '仅用于净资产观察' : '占投资组合'}</small>
                </div>
                <div>
                  <dt>每份平均成本</dt>
                  <dd className="num">{averageCostCny != null ? fmtCNYExact(averageCostCny) : '—'}</dd>
                  <small>人民币折算</small>
                </div>
                <div>
                  <dt>{isLongTermAsset ? '当前长期资产价值' : '当前持仓市值'}</dt>
                  <dd className="num">{fmtCNYExact(combined.value)}</dd>
                  <small>人民币口径</small>
                </div>
              </dl>
            </div>

            <div className="account-holdings" aria-label="账户持仓明细">
              <div className="account-holdings-head">
                <span>账户分布</span>
                <span>该资产在不同账户中的实际持有情况</span>
              </div>
              {(() => {
                const activePositions = positions.filter((position) => Math.abs(position.quantity) > 1e-8 || Math.abs(position.value) > 0.005)
                const closedPositions = positions.filter((position) => Math.abs(position.quantity) <= 1e-8 && Math.abs(position.value) <= 0.005)
                const renderRow = (position: (typeof positions)[number]) => {
                  const account = accountById.get(position.accountId)
                  const accountWeight = combined.value > 0 ? position.value / combined.value : 0
                  return (
                    <div key={position.accountId} className="account-holding-row">
                      <div className="account-holding-name">
                        <i style={{ background: CLASS_COLORS[asset.cls] }} />
                        <div>
                          <strong>{account?.name ?? '未知账户'}</strong>
                          <span>{account?.institution || CURRENCY_LABEL[account?.currency ?? asset.currency] || asset.currency}</span>
                        </div>
                      </div>
                      <div>
                        <span>数量</span>
                        <strong className="num">{fmtQty(position.quantity)}</strong>
                      </div>
                      <div>
                        <span>成本</span>
                        <strong className="num">{fmtCNYExact(position.costCny)}</strong>
                      </div>
                      <div>
                        <span>市值</span>
                        <strong className="num">{fmtCNYExact(position.value)}</strong>
                      </div>
                      <div>
                        <span>未实现盈亏</span>
                        <strong className={cx('num', position.unrealized >= 0 ? 'text-up' : 'text-down')}>
                          {fmtCNYExact(position.unrealized, { sign: true })}
                        </strong>
                      </div>
                      <div>
                        <span>持仓占比</span>
                        <strong className="num">{fmtPct(accountWeight)}</strong>
                      </div>
                    </div>
                  )
                }
                return (
                  <>
                    <div className="account-holdings-list">
                      {(activePositions.length > 0 ? activePositions : positions).map(renderRow)}
                    </div>
                    {activePositions.length > 0 && closedPositions.length > 0 && (
                      <details className="account-holdings-closed">
                        <summary>已清仓历史账户（{closedPositions.length}）</summary>
                        <div className="account-holdings-list">{closedPositions.map(renderRow)}</div>
                      </details>
                    )}
                  </>
                )
              })()}
            </div>
          </>
        ) : (
          <Empty>当前没有持仓，可在下方录入第一笔流水。</Empty>
        )}
      </section>

      <AssetHistory
        assetName={asset.name}
        currency={asset.currency}
        series={assetHistory}
        today={trading.today}
        longTerm={isLongTermAsset}
      />

      <section className="asset-workspace" aria-labelledby="asset-workspace-title">
        <header className="asset-workspace-header">
          <div>
            <h2 id="asset-workspace-title">{isLongTermAsset ? '长期资产记录' : '资产流水'}</h2>
          </div>
          <span>{txs.length} 条{isLongTermAsset ? '历史记录' : '历史流水'}</span>
        </header>

        {ctx.role !== 'VIEWER' && (
          <HashOpenDetails
            id="new-transaction"
            className="action-workspace"
            summary={<><span>{isLongTermAsset ? '添加记录' : '录入流水'}</span><small>{isLongTermAsset ? '购股、卖出、分红或估值' : '默认收起，需要时展开'}</small></>}
          >
            <div className="action-workspace-body">
              {compatibleAccounts.length > 0 ? (
                <TxForm
                  layout="wide"
                  initialAccountId={initialAccountId}
                  initialAssetId={asset.id}
                  holdings={holdingsIndex(state.valued)}
                  accounts={compatibleAccounts.map((account) => ({
                    id: account.id,
                    name: account.name,
                    currency: account.currency,
                    settlementAccountId: account.settlementAccountId,
                    settlementAccountName: account.settlementAccount?.name ?? null,
                  }))}
                  assets={[{
                    id: asset.id,
                    symbol: asset.symbol,
                    name: asset.name,
                    cls: asset.cls,
                    currency: asset.currency,
                    fundPolicy: asset.fundTradePolicy ? {
                      purchaseFeeRate: asset.fundTradePolicy.purchaseFeeRate,
                      redemptionFeeRules: asset.fundTradePolicy.redemptionFeeRules,
                      purchaseSuspendedFrom: asset.fundTradePolicy.purchaseSuspendedFrom?.toISOString() ?? null,
                      purchaseSuspendedUntil: asset.fundTradePolicy.purchaseSuspendedUntil?.toISOString() ?? null,
                      sourceName: asset.fundTradePolicy.sourceName,
                    } : null,
                  }]}
                />
              ) : (
                <p className="text-sm text-ink-faint">请先创建 {asset.currency} 账户后再录入流水。</p>
              )}
            </div>
          </HashOpenDetails>
        )}

        <Panel title={isLongTermAsset ? '历史记录' : '流水明细'} bodyClassName="p-0" right={<span className="num text-[13px] text-ink-faint">最近 {txs.length} 条</span>}>
          {txs.length === 0 ? (
            <Empty>暂无流水</Empty>
          ) : (
            <CollapsibleTable
              label="资产流水明细表"
              tableClassName="w-full text-[14px] whitespace-nowrap"
              head={(
                <thead>
                  <tr className="border-b border-line text-left text-[12px] tracking-wider text-ink-faint">
                    <th className="px-4 py-2.5 font-normal">日期</th>
                    <th className="px-2 py-2.5 font-normal">类型</th>
                    <th className="px-2 py-2.5 font-normal">账户</th>
                    <th className="px-2 py-2.5 text-right font-normal">数量</th>
                    <th className="px-2 py-2.5 text-right font-normal">单价</th>
                    <TransactionAmountHeaders />
                    <th className="px-2 py-2.5 text-right font-normal">备注</th>
                    <th className="px-4 py-2.5 text-right font-normal">操作</th>
                  </tr>
                </thead>
              )}
              rows={txs.map((t) => (
                <tr key={t.id} className={cx('border-b border-line/60 transition-colors hover:bg-panel2/50', t.voidedAt && 'opacity-40')}>
                  <td className="num px-4 py-2 text-ink-dim">{fmtDate(t.occurredAt)}</td>
                  <td className="px-2 py-2">
                    <Tag tone="dim">{TX_TYPE_LABEL[t.type]}</Tag>
                    {t.internal && <span className="ml-1 text-[12px] text-ink-faint">结算</span>}
                  </td>
                  <td className="px-2 py-2 text-ink-dim">{t.account.name}</td>
                  <td className="num px-2 py-2 text-right text-ink-dim">{t.quantity != null ? fmtQty(Number(t.quantity)) : '—'}</td>
                  <td className="num px-2 py-2 text-right text-ink-dim">{t.price != null ? fmtMoney(Number(t.price), asset.currency) : '—'}</td>
                  <TransactionAmountCells type={t.type} amount={Number(t.amount)} fee={Number(t.fee)} voidedAt={t.voidedAt} navSource={t.navSource} currency={asset.currency} />
                  <td className="max-w-[140px] truncate px-2 py-2 text-right text-[13px] text-ink-faint">{t.note ?? ''}</td>
                  <td className="px-4 py-2 text-right">
                    {t.voidedAt ? (
                      <span className="text-[12px] text-ink-faint">已冲正</span>
                    ) : (
                      ctx.role !== 'VIEWER' && t.type !== 'REVERSAL' && <ReverseButton id={t.id} label={`${TX_TYPE_LABEL[t.type]} ${fmtMoney(Number(t.amount), asset.currency)}`} />
                    )}
                  </td>
                </tr>
              ))}
            />
          )}
          {hiddenHistoryCount > 0 && (
            <p className="border-t border-line px-4 py-3 text-[12px] text-ink-faint">
              另有 {hiddenHistoryCount} 条冲正或已作废记录
              <Link href="/transactions?history=all" className="ml-2 text-accent hover:underline">查看冲正历史 →</Link>
            </p>
          )}
        </Panel>
      </section>

      <section className="asset-workspace" aria-label="资产设置">
        <HashOpenDetails
          id="asset-settings"
          className="action-workspace"
          summary={<><span>资产设置</span><small>名称、分类、币种和标签</small></>}
        >
          <div className="action-workspace-body">
            <AssetMetaForm
              assetId={asset.id}
              initialSymbol={asset.symbol}
              initialName={asset.name}
              initialClass={asset.cls}
              initialCurrency={asset.currency}
              initialManual={asset.manual}
              initialTags={asset.tags}
              initialNote={asset.note ?? ''}
              initialStyle={asset.style}
              transactionCount={transactionCount}
              canWrite={ctx.role !== 'VIEWER'}
            />
          </div>
        </HashOpenDetails>
      </section>
    </div>
  )
}
