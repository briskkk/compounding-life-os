// 账本派生的持仓明细、组合分组与手动估值入口。
import Link from 'next/link'
import { getSession } from '@/lib/session'
import { loadEngineState } from '@/lib/queries'
import { prisma } from '@/lib/db'
import { scopedDb } from '@/lib/scoped'
import { Empty, PageHeader, Panel, SetupScreen, Tag, ScopeLabel } from '@/components/ui'
import { groupByTag, parseTags } from '@/lib/engine/groups'
import { buildPositionTable, POSITION_CLASSES } from '@/lib/engine/position-table'
import { ASSET_CLASS_LABEL } from '@/lib/labels'
import { cx, fmtCNY, fmtCNYExact, fmtNum, fmtPct, fmtPrice, fmtQty } from '@/lib/format'
import { CLASS_COLORS } from '@/lib/colors'
import { PositionSourceTag, ValuationSourceSummary } from '@/components/valuation-source'
import { holdingAriaSort } from '@/lib/engine/holding-sort'
import { PositionSortHeader } from '@/components/position-sort-header'
import { isInvestableAsset, isPortfolioAssetClass } from '@/lib/asset-classification'
import { PositionTableScroll } from '@/components/position-table-scroll'
import { MobilePositionList } from '@/components/mobile-position-list'
import { HashOpenDetails } from '@/components/hash-open-details'
import { AssetDomainNav } from '@/components/asset-domain-nav'
import { AssetClassificationEditor, type ClassificationRow } from '@/components/asset-classification-editor'
import { buildPortfolioStrategyAllocation, UNASSIGNED_STRATEGY } from '@/lib/engine/strategy-allocation'

export const dynamic = 'force-dynamic'

export default async function PositionsPage({ searchParams }: { searchParams: Promise<{ tag?: string; sort?: string; cls?: string; view?: string }> }) {
  const sp = await searchParams
  const ctx = await getSession()
  if (!ctx) return <SetupScreen />
  const db = scopedDb(prisma, ctx)
  const activeView = sp.view === 'composition' ? 'composition' : 'holdings'
  const [state, accounts, assetsRaw, strategyTargets] = await Promise.all([
    loadEngineState(ctx),
    db.account.findMany(),
    db.asset.findMany(),
    activeView === 'composition' ? db.strategyTarget.findMany({ select: { name: true, targetWeight: true, tolerance: true } }) : [],
  ])
  const accountName = new Map(accounts.map((a) => [a.id, a.name]))
  const assetTags = new Map(assetsRaw.map((a) => [a.id, parseTags(a.tags)]))
  const m = state.metrics

  const currentPositions = state.valued.filter(({ quantity, value }) => Math.abs(quantity) > 1e-9 || value > 0)
  const { allRows, mergedRows, activeTag, activeSort, activeClass, totalHeld, rows, accountsByAsset } =
    buildPositionTable(currentPositions, state.quotes, assetTags, { ...sp, sort: sp.sort?.startsWith('dayPnl-') ? undefined : sp.sort })
  const groups = groupByTag(allRows, assetTags)
  const classOrder = POSITION_CLASSES
  const exportParams = new URLSearchParams({ sort: activeSort })
  if (activeTag) exportParams.set('tag', activeTag)
  if (activeClass) exportParams.set('cls', activeClass)

  const manualAssets = state.assets.filter((a) => isPortfolioAssetClass(a.cls) && (a.manual || a.cls === 'REAL_ESTATE'))
  const totalUnrealized = mergedRows.reduce((sum, position) => sum + position.unrealized, 0)
  const heldClassCount = classOrder.filter((cls) => m.byClass[cls] > 0).length
  const heldAccountCount = new Set(allRows.map((v) => v.accountId)).size

  let strategyAllocation: ReturnType<typeof buildPortfolioStrategyAllocation> | null = null
  let classificationRows: ClassificationRow[] = []
  let strategyGroupNames: string[] = []
  if (activeView === 'composition') {
    const groupByAsset = new Map(assetsRaw.map((asset) => [asset.id, asset.strategyGroup]))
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

      <section className="asset-summary-grid" aria-label="资产概况">
        <div>
          <span>可投资资产</span>
          <strong className="num">{fmtCNY(state.investable)}</strong>
          <p>现金与可交易资产 + 在途</p>
        </div>
        <div>
          <span title="含房产，不含在途资金和长期持股">持仓总市值</span>
          <strong className="num">{fmtCNY(totalHeld)}</strong>
          <p>含房产 · 不含在途 {fmtCNY(state.inTransit)}</p>
        </div>
        <div>
          <span>未实现盈亏</span>
          <strong className={cx('num', totalUnrealized >= 0 ? 'text-up' : 'text-down')}>{fmtCNY(totalUnrealized, { sign: true })}</strong>
          <p>当前市值与剩余成本之差</p>
        </div>
        <div>
          <span>持仓与账户</span>
          <strong className="num">{mergedRows.length} 项 · {heldAccountCount} 个</strong>
          <p>{heldClassCount} 类资产，同一资产跨账户合并</p>
        </div>
      </section>

      <ValuationSourceSummary
        items={mergedRows.map((p) => ({
          priceSource: p.priceSource,
          marketSource: state.quotes.get(p.asset.symbol)?.source,
          value: p.value,
        }))}
      />

      {activeView === 'holdings' && <section className="asset-filter-bar" aria-label="持仓筛选">
        <Link href={`/positions?sort=${activeSort}${activeTag ? `&tag=${encodeURIComponent(activeTag)}` : ''}`} className={cx('rounded-lg border px-4 py-2 text-[15px] transition-colors', !activeClass ? 'border-accent bg-accent text-bg' : 'border-line text-ink-dim hover:border-ink-faint')}>全部</Link>
        {classOrder.map((cls) => (
          <Link
            key={cls}
            href={`/positions?sort=${activeSort}&cls=${cls}${activeTag ? `&tag=${encodeURIComponent(activeTag)}` : ''}`}
            className={cx('rounded-lg border px-4 py-2 text-[15px] transition-colors', activeClass === cls ? 'border-accent bg-accent text-bg' : 'border-line text-ink-dim hover:border-ink-faint')}
          >
            {ASSET_CLASS_LABEL[cls]}
          </Link>
        ))}
        {groups.length > 0 && <span className="mx-2 h-5 w-px bg-line" />}
        {groups.map((g) => (
            <Link
              key={g.tag}
              href={activeTag === g.tag
                ? `/positions?sort=${activeSort}${activeClass ? `&cls=${activeClass}` : ''}`
                : `/positions?tag=${encodeURIComponent(g.tag)}&sort=${activeSort}${activeClass ? `&cls=${activeClass}` : ''}`}
              className={cx(
                'rounded-lg border px-4 py-2 text-[15px] transition-colors',
                activeTag === g.tag ? 'border-accent text-accent' : 'border-line text-ink-faint hover:border-ink-faint',
              )}
            >
              {g.tag} <span className="num ml-1 text-[13px]">({g.count})</span>
            </Link>
        ))}
      </section>}

      {activeView === 'holdings' && <>
      <div>
        {/* 持仓明细 */}
        <Panel
          title={activeTag ? `持仓明细 · ${activeTag}` : '持仓明细'}
          bodyClassName="p-0"
          right={(
            <div className="flex flex-wrap items-center gap-2">
              <a
                href={`/api/export/positions?${exportParams}`}
                download
                title="导出当前筛选与排序的持仓，跨账户合并，不含在途资金"
                className="inline-flex min-h-10 items-center rounded-lg border border-line px-3 text-[13px] text-ink-dim hover:border-accent hover:text-accent"
              >
                导出持仓 CSV
              </a>
              {activeTag && (
                <Link href={`/positions?sort=${activeSort}${activeClass ? `&cls=${activeClass}` : ''}`} className="text-[12px] text-ink-faint hover:text-ink">
                  清除筛选 ×
                </Link>
              )}
            </div>
          )}
        >
          {rows.length === 0 ? (
            <Empty action={{ href: '/transactions#new-entry', label: '录入流水' }}>暂无持仓 — 先录入流水</Empty>
          ) : (
            <>
              <MobilePositionList
                rows={rows}
                sort={activeSort}
                accountNames={accountName}
                accountsByAsset={accountsByAsset}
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
                          <i className="inline-block h-1.5 w-1.5 rounded-full" style={{ background: CLASS_COLORS[p.asset.cls] }} />
                          <div>
                            <Link href={`/positions/${p.assetId}`} className="text-ink transition-colors hover:text-accent">
                              {p.asset.name}
                            </Link>
                            <div className="num text-[12px] text-ink-faint">
                              {p.asset.symbol}
                              {(assetTags.get(p.assetId) ?? []).map((t) => (
                                <span key={t} className="ml-1.5 rounded border border-line bg-panel2 px-1 py-px text-[12px] text-ink-faint">
                                  {t}
                                </span>
                              ))}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="num px-2 py-2.5 text-right text-ink">{fmtCNYExact(p.value)}</td>
                      <td className="num px-2 py-2.5 text-right text-ink-dim">
                        {fmtPct(totalHeld > 0 ? p.value / totalHeld : 0)}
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
      <section className="asset-in-transit" aria-label="在途资金">
        <div>
          <span><ScopeLabel scope="IN_TRANSIT" /></span>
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
