// 账本派生的持仓明细、组合分组与手动估值入口。
import Link from 'next/link'
import { getSession } from '@/lib/session'
import { loadEngineState } from '@/lib/queries'
import { prisma } from '@/lib/db'
import { scopedDb } from '@/lib/scoped'
import { Empty, PageHeader, Panel, SetupScreen, Tag, ScopeLabel } from '@/components/ui/ui'
import type { ValuedPosition } from '@/lib/engine/valuation'
import { buildPositionTable } from '@/lib/engine/position-table'
import { cx, fmtCNY, fmtCNYExact, fmtNum, fmtPct, fmtPrice, fmtQty } from '@/lib/format'
import { PositionSourceTag, ValuationSourceSummary } from '@/components/ui/valuation-source'
import { holdingAriaSort } from '@/lib/engine/holding-sort'
import { PositionSortHeader } from '@/components/positions/position-sort-header'
import { PositionSearchBar } from '@/components/positions/position-search-bar'
import { isInvestableAsset, isPortfolioAssetClass } from '@/lib/asset-classification'
import { PositionTableScroll } from '@/components/positions/position-table-scroll'
import { PositionInsights, type InsightGroupDrift, type InsightHolding } from '@/components/positions/position-insights'
import { MobilePositionList } from '@/components/positions/mobile-position-list'
import { HashOpenDetails } from '@/components/ui/hash-open-details'
import { AssetDomainNav } from '@/components/layout/asset-domain-nav'
import { AssetClassificationEditor, type ClassificationRow } from '@/components/positions/asset-classification-editor'
import { buildPortfolioStrategyAllocation, strategyName, UNASSIGNED_STRATEGY } from '@/lib/engine/strategy-allocation'

export const dynamic = 'force-dynamic'

function summarizePositions(positions: ValuedPosition[], accountsByAsset: Map<string, Set<string>>) {
  let value = 0
  let cost = 0
  let unrealized = 0
  const accounts = new Set<string>()
  for (const position of positions) {
    value += position.value
    cost += position.costCny
    unrealized += position.unrealized
    for (const id of accountsByAsset.get(position.assetId) ?? []) accounts.add(id)
  }
  return { value, cost, unrealized, accountCount: accounts.size }
}

export default async function PositionsPage({ searchParams }: { searchParams: Promise<{ group?: string; sort?: string; view?: string; q?: string; account?: string; pnl?: string }> }) {
  const sp = await searchParams
  const ctx = await getSession()
  if (!ctx) return <SetupScreen />
  const db = scopedDb(prisma, ctx)
  const activeView = sp.view === 'composition' ? 'composition' : 'holdings'
  const [state, accounts, assetsRaw, strategyTargets] = await Promise.all([
    loadEngineState(ctx),
    db.account.findMany(),
    db.asset.findMany(),
    db.strategyTarget.findMany({ select: { name: true, targetWeight: true, tolerance: true } }),
  ])
  const accountName = new Map(accounts.map((a) => [a.id, a.name]))
  const groupByAsset = new Map(assetsRaw.map((asset) => [asset.id, asset.strategyGroup]))

  const currentPositions = state.valued.filter(({ quantity, value }) => Math.abs(quantity) > 1e-9 || value > 0)
  const { mergedRows, activeGroup, groupCounts, activeSort, totalHeld, rows: rawRows, accountsByAsset } =
    buildPositionTable(currentPositions, state.quotes, new Map(), {
      group: activeView === 'holdings' && typeof sp.group === 'string' ? sp.group : undefined,
      strategyByAsset: groupByAsset,
      sort: sp.sort?.startsWith('dayPnl-') ? undefined : sp.sort,
    })
  const searchQuery = (sp.q ?? '').trim()
  const filterAccount = sp.account ?? ''
  const filterPnl = sp.pnl === 'gain' || sp.pnl === 'loss' ? sp.pnl : ''
  const rows = rawRows.filter(({ position }) => {
    if (searchQuery) {
      const hay = `${position.asset.name} ${position.asset.symbol}`.toLowerCase()
      if (!hay.includes(searchQuery.toLowerCase())) return false
    }
    if (filterAccount && !accountsByAsset.get(position.assetId)?.has(filterAccount)) return false
    if (filterPnl === 'gain' && position.unrealized <= 0) return false
    if (filterPnl === 'loss' && position.unrealized >= 0) return false
    return true
  })
  const groups = [...groupCounts.entries()].sort(([a], [b]) => Number(a === UNASSIGNED_STRATEGY) - Number(b === UNASSIGNED_STRATEGY)
    || a.localeCompare(b, 'zh-CN'))
  const exportParams = new URLSearchParams({ sort: activeSort })
  if (activeGroup) exportParams.set('group', activeGroup)

  const manualAssets = state.assets.filter((a) => isPortfolioAssetClass(a.cls) && (a.manual || a.cls === 'REAL_ESTATE'))
  const displayedPositions = activeGroup ? rows.map(({ position }) => position) : mergedRows
  const { value, cost, unrealized, accountCount } = summarizePositions(displayedPositions, accountsByAsset)

  // 多维持仓洞察数据（仅在持仓明细视图装配，复用于盈亏贡献/目标偏离/风险穿透）
  const targetWeightByGroup = new Map(strategyTargets.map((t) => [t.name, Number(t.targetWeight)]))
  const insightHoldings: InsightHolding[] = mergedRows
    .filter((p) => isInvestableAsset(p.asset) && p.asset.cls !== 'CASH')
    .map((p) => ({
      assetId: p.assetId,
      name: p.asset.name,
      symbol: p.asset.symbol,
      group: strategyName(groupByAsset.get(p.assetId)),
      value: p.value,
      weight: totalHeld > 0 ? p.value / totalHeld : 0,
      unrealized: p.unrealized,
      unrealizedPct: p.unrealizedPct,
    }))
  const investableTotalForInsights = mergedRows
    .filter((p) => isInvestableAsset(p.asset))
    .reduce((s, p) => s + p.value, 0)
  const groupStats = new Map<string, { count: number; value: number }>()
  for (const p of mergedRows) {
    if (!isInvestableAsset(p.asset)) continue
    const gName = strategyName(groupByAsset.get(p.assetId))
    const cur = groupStats.get(gName) ?? { count: 0, value: 0 }
    cur.count += 1
    cur.value += p.value
    groupStats.set(gName, cur)
  }
  const insightGroupDrifts: InsightGroupDrift[] = [...groupStats.entries()].map(([name, st]) => {
    const w = investableTotalForInsights > 0 ? st.value / investableTotalForInsights : 0
    const tw = targetWeightByGroup.get(name) ?? null
    const drift = tw != null ? w - tw : null
    const rebalanceAmount = drift != null ? -drift * investableTotalForInsights : null
    return { name, count: st.count, value: st.value, weight: w, targetWeight: tw, drift, rebalanceAmount }
  })

  let strategyAllocation: ReturnType<typeof buildPortfolioStrategyAllocation> | null = null
  let classificationRows: ClassificationRow[] = []
  let strategyGroupNames: string[] = []
  if (activeView === 'composition') {
    strategyAllocation = buildPortfolioStrategyAllocation(state, groupByAsset, strategyTargets)
    const heldAssetIds = new Set(mergedRows.map(({ assetId }) => assetId))
    classificationRows = assetsRaw
      .filter((asset) => isInvestableAsset(asset) && heldAssetIds.has(asset.id))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
      .map(({ id, name, symbol, strategyGroup }) => ({ id, name, symbol, strategyGroup }))
    strategyGroupNames = [...new Set([
      ...groupByAsset.values(),
      ...strategyTargets.map((target) => target.name),
    ])].filter((name) => name && name !== UNASSIGNED_STRATEGY).sort()
  }

  return (
    <div className="page-shell positions-shell">
      <PageHeader title="资产" />

      <AssetDomainNav active={activeView} />

      {activeView === 'holdings' && <section className="asset-filter-bar" aria-label="持仓筛选">
        <Link
          href={`/positions?sort=${activeSort}`}
          aria-current={!activeGroup ? 'page' : undefined}
          className={cx('rounded-lg border px-4 py-2 text-[15px]', !activeGroup ? 'border-accent bg-accent text-bg' : 'border-line text-ink-dim hover:border-ink-faint')}
        >全部</Link>
        {groups.map(([name, count]) => (
          <Link
            key={name}
            href={`/positions?${new URLSearchParams({ group: name, sort: activeSort })}`}
            aria-current={activeGroup === name ? 'page' : undefined}
            className={cx('max-w-full rounded-lg border px-4 py-2 text-[15px]', activeGroup === name ? 'border-accent bg-accent text-bg' : 'border-line text-ink-dim hover:border-ink-faint')}
          >
            <span className="min-w-0 [overflow-wrap:anywhere]">{name}</span> <span className="num ml-1 shrink-0 text-[13px]">({count})</span>
          </Link>
        ))}
      </section>}

      <section className="asset-summary-grid" aria-label={activeGroup ? `${activeGroup}持仓概况` : '资产概况'}>
        {activeGroup ? (
          <div>
            <span>持仓市值</span>
            <strong className="num">{fmtCNY(value)}</strong>
            <p>占全部持仓市值 {fmtPct(totalHeld > 0 ? value / totalHeld : null)}</p>
          </div>
        ) : <div>
          <span>可投资资产</span>
          <strong className="num">{fmtCNY(state.investable)}</strong>
          <p>现金与可交易资产 + 在途</p>
        </div>}
        {activeGroup ? (
          <div>
            <span>持仓成本</span>
            <strong className="num">{fmtCNY(cost)}</strong>
            <p>剩余持仓成本</p>
          </div>
        ) : <div>
          <span title={displayedPositions.some((p) => p.asset.cls === 'REAL_ESTATE') ? '含房产，不含在途资金和长期持股' : '当前持仓合计，不含在途资金'}>持仓总市值</span>
          <strong className="num">{fmtCNY(totalHeld)}</strong>
          <p>{displayedPositions.some((p) => p.asset.cls === 'REAL_ESTATE') ? '含房产 · ' : ''}不含在途 {fmtCNY(state.inTransit)}</p>
        </div>}
        <div>
          <span>未实现盈亏</span>
          <strong className={cx('num', unrealized >= 0 ? 'text-up' : 'text-down')}>{fmtCNY(unrealized, { sign: true })}</strong>
          <p>当前市值与剩余成本之差</p>
        </div>
        <div>
          <span>持仓与账户</span>
          <strong className="num">{displayedPositions.length} 项 · {accountCount} 个</strong>
          <p>同一资产跨账户合并</p>
        </div>
      </section>

      <ValuationSourceSummary
        items={displayedPositions.map((p) => ({
          priceSource: p.priceSource,
          marketSource: state.quotes.get(p.asset.symbol)?.source,
          value: p.value,
        }))}
      />

      {activeView === 'holdings' && <>
      <div>
        {/* 持仓明细 */}
        <Panel
          title={activeGroup ? `持仓明细 · ${activeGroup}` : '持仓明细'}
          bodyClassName="p-0"
          right={(
            <div className="flex flex-wrap items-center gap-2">
              <PositionSearchBar
                accounts={accounts.map((a) => ({ id: a.id, name: a.name }))}
                group={activeGroup ?? undefined}
                sort={activeSort}
                q={searchQuery}
                account={filterAccount}
                pnl={filterPnl}
                matched={rows.length}
                total={rawRows.length}
              />
              <a
                href={`/api/export/positions?${exportParams}`}
                download
                title="导出当前筛选与排序的持仓，跨账户合并，不含在途资金"
                className="inline-flex min-h-8 items-center rounded-md border border-line px-2.5 text-[12px] text-ink-dim hover:border-accent hover:text-accent"
              >
                导出持仓 CSV
              </a>
              {activeGroup && (
                <Link href={`/positions?sort=${activeSort}`} className="text-[12px] text-ink-faint hover:text-ink">
                  清除筛选 ×
                </Link>
              )}
            </div>
          )}
        >
          {rows.length === 0 ? (
            activeGroup || searchQuery || filterAccount || filterPnl
              ? <Empty action={{ href: `/positions?sort=${activeSort}`, label: '查看全部持仓' }}>当前筛选下暂无持仓</Empty>
              : <Empty action={{ href: '/transactions#new-entry', label: '录入流水' }}>暂无持仓</Empty>
          ) : (
            <>
              <MobilePositionList
                rows={rows}
                sort={activeSort}
                accountNames={accountName}
                accountsByAsset={accountsByAsset}
                strategyByAsset={groupByAsset}
                marketSources={new Map([...state.quotes].map(([symbol, quote]) => [symbol, quote.source]))}
              />
              <PositionTableScroll
                assets={manualAssets.map((a) => {
                  const pos = state.valued.find((v) => v.assetId === a.id)
                  return { id: a.id, name: a.name, accountId: pos?.accountId ?? '', current: pos?.value ?? null }
                })}
              >
              <table className="positions-table w-full text-[14px] whitespace-nowrap">
              <thead>
                <tr className="border-b border-line text-left text-[12px] tracking-wider text-ink-faint">
                  <th scope="col" className="px-4 py-2.5 font-normal" aria-sort={holdingAriaSort(activeSort, 'name')}>
                    <PositionSortHeader label="资产" sortKey="name" sort={activeSort} />
                  </th>
                  <th scope="col" className="px-2 py-2.5 text-right font-normal" aria-sort={holdingAriaSort(activeSort, 'value')}>
                    <PositionSortHeader label="市值" sortKey="value" sort={activeSort} className="justify-end" />
                  </th>
                  <th scope="col" className="px-2 py-2.5 text-right font-normal" aria-sort={holdingAriaSort(activeSort, 'weight')}>
                    <PositionSortHeader label="权重" sortKey="weight" sort={activeSort} className="justify-end" />
                  </th>
                  <th scope="col" className="px-2 py-2.5 text-right font-normal">成本</th>
                  <th scope="col" className="px-2 py-2.5 text-right font-normal" aria-sort={holdingAriaSort(activeSort, 'unrealizedPnl')}>
                    <PositionSortHeader label="未实现盈亏" sortKey="unrealizedPnl" sort={activeSort} className="justify-end" />
                  </th>
                  <th scope="col" className="px-2 py-2.5 font-normal">账户</th>
                  <th scope="col" className="px-2 py-2.5 text-right font-normal">数量</th>
                  <th scope="col" className="px-2 py-2.5 text-right font-normal">现价 / 来源</th>
                  <th scope="col" className="px-4 py-2.5 text-right font-normal">流动性</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line/60">
                {rows.map(({ position: p }) => {
                  const illiquid = !isInvestableAsset(p.asset)
                  return (
                    <tr key={`${p.accountId}:${p.assetId}`} className="transition-colors hover:bg-panel2/50">
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-2">
                          <div>
                            <Link href={`/positions/${p.assetId}`} className="text-ink transition-colors hover:text-accent">
                              {p.asset.name}
                            </Link>
                            <div className="num text-[12px] text-ink-faint">
                              {p.asset.symbol}
                              <span className="ml-1.5 rounded border border-line bg-panel2 px-1 py-px text-[12px] text-ink-faint">
                                {strategyName(groupByAsset.get(p.assetId))}
                              </span>
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="num px-2 py-2.5 text-right text-ink">{fmtCNYExact(p.value)}</td>
                      <td className="num px-2 py-2.5 text-right text-ink-dim">
                        {(() => {
                          const w = totalHeld > 0 ? p.value / totalHeld : 0
                          return (
                            <span className="weight-bar-cell">
                              <span>{fmtPct(w)}</span>
                              <i className="weight-bar-track" aria-hidden="true"><b style={{ width: `${Math.min(100, w * 100)}%` }} /></i>
                            </span>
                          )
                        })()}
                      </td>
                      <td className="num px-2 py-2.5 text-right text-ink-dim">
                        {fmtCNYExact(p.costCny)}
                        {p.asset.currency !== 'CNY' && <div className="text-[12px] text-ink-faint">{p.asset.currency} 资产</div>}
                      </td>
                      <td className={cx('num px-2 py-2.5 text-right', p.unrealized >= 0 ? 'text-up' : 'text-down')}>
                        {fmtCNYExact(p.unrealized, { sign: true })}
                        <div className="text-[12px] opacity-80">{fmtPct(p.unrealizedPct, { sign: true })}</div>
                      </td>
                      <td className="px-2 py-2.5 text-ink-dim">
                        {(() => {
                          const accs = [...(accountsByAsset.get(p.assetId) ?? [])].map((id) => accountName.get(id) ?? '—')
                          if (accs.length <= 1) return accs[0] ?? '—'
                          if (accs.length === 2) return accs.join('、')
                          return `${accs.length} 个账户`
                        })()}
                      </td>
                      <td className="num px-2 py-2.5 text-right text-ink">
                        {fmtQty(p.quantity)}
                        {p.quantity - p.availableQty > 1e-8 && (
                          <div className="text-[12px] text-ink-faint">{fmtQty(p.quantity - p.availableQty)} 确认中</div>
                        )}
                      </td>
                      <td className="num px-2 py-2.5 text-right text-ink-dim">
                        {p.price != null ? fmtPrice(p.price) : '—'}
                        <div className="mt-1">
                          <PositionSourceTag
                            priceSource={p.priceSource}
                            marketSource={state.quotes.get(p.asset.symbol)?.source}
                            showProvider
                          />
                        </div>
                        {p.priceSource === 'MANUAL' && p.lastValuationAt && (
                          <div className="mt-0.5 text-[12px] text-ink-faint">更新于 {p.lastValuationAt.toISOString().slice(0, 10)}</div>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        {illiquid ? (
                          <Tag tone="violet">低流动性</Tag>
                        ) : (
                          <Tag tone="info">可投资</Tag>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
              </table>
              </PositionTableScroll>
            </>
          )}
        </Panel>
      </div>
      <PositionInsights holdings={insightHoldings} groupDrifts={insightGroupDrifts} />

      <section className="asset-in-transit" aria-label="在途资金">
        <div>
          <span>{activeGroup ? '全组合在途资金' : <ScopeLabel scope="IN_TRANSIT" />}</span>
          <strong className="num">{fmtCNY(state.inTransit)}</strong>
        </div>
        <p>申购待确认 {fmtCNY(state.purchaseInTransit)} · 赎回待到账 {fmtCNY(state.redemptionInTransit)}。份额或到账确认后才进入对应持仓或现金。</p>
        <div>
          {state.purchaseInTransit > 0 && <Link href="/fund-confirmations">核对基金份额 →</Link>}
          {state.redemptionInTransit > 0 && <Link href="/accounts?view=calendar">查看到账日历 →</Link>}
          {state.inTransit === 0 && <span>当前没有在途资金</span>}
        </div>
      </section>
      </>}

      {strategyAllocation && (
        <Panel title="组合分组" right={(
          <Link href="/allocation?view=strategy" className="text-sm text-accent">设置目标权重</Link>
        )}>
          {strategyAllocation.rows.length ? (
            <>
              <p className="mb-3 text-xs text-ink-faint">配置权重含在途资金，与配置目标页使用同一口径。</p>
              <div className="min-w-0 overflow-x-auto">
                <table className="w-full text-sm" aria-label="组合配置概览">
                  <thead className="border-b border-line text-xs text-ink-faint">
                    <tr className="whitespace-nowrap">
                      <th scope="col" className="px-2 py-2 text-left font-medium">组合</th>
                      <th scope="col" className="px-2 py-2 text-right font-medium">持仓市值</th>
                      <th scope="col" className="px-2 py-2 text-right font-medium">配置权重</th>
                      <th scope="col" className="px-2 py-2 text-right font-medium">目标权重</th>
                      <th scope="col" className="px-2 py-2 text-right font-medium">偏离</th>
                      <th scope="col" className="px-2 py-2 text-right font-medium">查看表现</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line/60">
                    {strategyAllocation.rows.map((row) => {
                      const held = strategyAllocation.heldAmounts.get(row.name) ?? 0
                      const inTransit = row.currentAmount - held
                      const drift = row.driftWeight * 100
                      return (
                        <tr key={row.name}>
                          <th scope="row" className="min-w-20 break-words px-2 text-left font-medium">{row.name}</th>
                          <td className="num whitespace-nowrap px-2 text-right">
                            {fmtCNY(held)}
                            {inTransit > 0.005 && <small className="block text-xs text-ink-faint">在途 {fmtCNY(inTransit)}</small>}
                          </td>
                          <td className="num whitespace-nowrap px-2 text-right">{fmtPct(row.currentWeight)}</td>
                          <td className="num whitespace-nowrap px-2 text-right">{strategyAllocation.configured ? fmtPct(row.targetWeight) : '—'}</td>
                          <td className={cx('num whitespace-nowrap px-2 text-right', strategyAllocation.configured && row.status !== 'IN_RANGE' && 'text-amber')}>
                            {strategyAllocation.configured ? `${drift >= 0.05 ? '+' : ''}${fmtNum(Math.abs(drift) < 0.05 ? 0 : drift, 1)} 个百分点` : '—'}
                          </td>
                          <td className="whitespace-nowrap px-2 text-right">
                            {held > 0 ? (
                              <div className="flex justify-end gap-3">
                                <Link prefetch={false} href={`/watch?group=${encodeURIComponent(row.name)}#watch-groups`} className="text-accent" aria-label={`看${row.name}今日表现`}>今日表现</Link>
                                <Link prefetch={false} href={`/review/groups?scope=${encodeURIComponent(`strategy:${row.name}`)}`} className="text-accent" aria-label={`复盘${row.name}`}>分组复盘</Link>
                              </div>
                            ) : '—'}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </>
          ) : <Empty>暂无可配置的组合持仓</Empty>}
          {classificationRows.length > 0 && (
            <HashOpenDetails id="manage-groups" className="mt-5 scroll-mt-24 [&>summary]:w-fit [&>summary]:cursor-pointer [&>summary]:text-sm [&>summary]:text-accent" summary="管理分组">
              <AssetClassificationEditor rows={classificationRows} groupNames={strategyGroupNames} canWrite={ctx.role !== 'VIEWER'} />
            </HashOpenDetails>
          )}
        </Panel>
      )}
    </div>
  )
}
