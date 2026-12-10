// 家庭总览通过账本和快照展示资产、待核对事项与目标。
import Link from 'next/link'
import { loadEngineState, loadGoals, loadHouseholdWealthSeries, type EngineState } from '@/lib/queries'
import { getSession } from '@/lib/session'
import { prisma } from '@/lib/db'
import { scopedDb, type FamilyCtx } from '@/lib/scoped'
import { Empty, SetupScreen, ScopeLabel } from '@/components/ui/ui'
import { HouseholdCompositionChart, WealthChart } from '@/components/ui/charts'
import { OverviewWealthAttribution } from '@/components/positions/overview-wealth-attribution'
import { isInvestableAsset } from '@/lib/asset-classification'
import { C } from '@/lib/colors'
import { cx, fmtCNY, fmtDate, fmtMonth, fmtPct } from '@/lib/format'
import { ValuationSourceSummary } from '@/components/ui/valuation-source'
import { mergePositionsByAsset } from '@/lib/engine/merge'
import { compactRecentSeries } from '@/lib/engine/series-sampling'
import { dateKeyAt } from '@/lib/engine/watch-market'
import { buildOverviewTasks, type OverviewTask } from '@/lib/engine/overview-tasks'
import type { InvestmentPlanInput, InvestmentPlanBuy } from '@/lib/engine/investment-plan'

export const dynamic = 'force-dynamic'

/** 目标达成月份：与目标页同一写法（null = 按当前投入 100 年内未达标） */
function targetMonth(months: number | null): string {
  if (months == null) return '100 年内未达标'
  const date = new Date()
  date.setMonth(date.getMonth() + months)
  return fmtMonth(date)
}

/** 对账凭证 detail 的读取口径（与月结中心一致）：version 1 且 asOfDate 落在该月 */
function reconciliationAccountId(detail: string | null, month: string, entityId: string | null): string | null {
  if (!detail || !entityId) return null
  try {
    const parsed = JSON.parse(detail) as { version?: number; asOfDate?: string }
    return parsed.version === 1 && parsed.asOfDate?.startsWith(month) ? entityId : null
  } catch {
    return null
  }
}

/** 待办证据行：金额与日期按可读中文拼装，数字仍来自引擎返回值 */
function taskDetail(task: OverviewTask): string {
  if (task.key === 'FUND_CONFIRMATION') {
    const { assetName, amount, navDate } = task.evidence
    const parts = [assetName, amount == null ? null : `合计 ${fmtCNY(amount)}`, navDate ? `${navDate} 净值` : null]
    return parts.filter(Boolean).join(' · ')
  }
  if (task.key === 'INVESTMENT_PLAN') {
    return `${task.evidence.planCount ?? 0} 条计划 · ${task.detail}`
  }
  if (task.key === 'ACCOUNT_RECONCILIATION') {
    const names = task.evidence.accountNames ?? []
    return `${names.join('、')}${task.count > names.length ? ' 等' : ''} · ${task.detail}`
  }
  return task.detail
}

export default async function OverviewPage() {
  const ctx = await getSession()
  if (!ctx) return <SetupScreen />
  const state = loadEngineState(ctx)

  return (
    <div className="page-shell overview-dashboard">
      <header className="overview-page-header">
        <h1>总览</h1>
        {ctx.role !== 'VIEWER' && <Link href="/transactions#new-entry" className="overview-entry-action">＋ 录入流水</Link>}
      </header>
      <HouseholdOverview ctx={ctx} statePromise={state} />
    </div>
  )
}

async function HouseholdOverview({ ctx, statePromise }: { ctx: FamilyCtx; statePromise: Promise<EngineState> }) {
  const db = scopedDb(prisma, ctx)

  const now = new Date()
  const currentMonth = dateKeyAt(now).slice(0, 7)
  const monthStart = new Date(`${currentMonth}-01T00:00:00+08:00`)
  const [state, accountCount, registeredAssetCount, monthTxs, reconcileLogs, accounts, planRows, monthBuys, planReviews] = await Promise.all([
    statePromise,
    db.account.count(),
    db.asset.count({ where: { cls: { not: 'CASH' } } }),
    db.transaction.findMany({
      where: { occurredAt: { gte: monthStart, lte: now }, voidedAt: null },
      select: { accountId: true },
    }),
    db.auditLog.findMany({
      where: { action: 'RECONCILE', entity: 'Account' },
      select: { entityId: true, detail: true },
    }),
    db.account.findMany({ select: { id: true, name: true } }),
    db.investmentPlan.findMany({ include: { assets: true }, orderBy: { createdAt: 'asc' } }),
    db.transaction.findMany({
      where: { type: 'BUY', voidedAt: null, occurredAt: { gte: monthStart, lte: now } },
      select: { id: true, accountId: true, assetId: true, amount: true, occurredAt: true, navSource: true },
    }),
    db.investmentPlanDayReview.findMany({
      where: { scheduledDate: { gte: monthStart, lte: now } },
      select: { planId: true, scheduledDate: true, revokedAt: true },
    }),
  ])

  const [series, goals] = await Promise.all([loadHouseholdWealthSeries(ctx, state), loadGoals(ctx, state)])
  const setupSteps = [
    { done: accountCount > 0, title: '建立账户', why: '银行卡、券商或房产，资产需要托管位置', href: '/accounts#new-account', action: '新建账户 →' },
    { done: registeredAssetCount > 0, title: '登记资产', why: '股票、基金代码自动识别行情，房产等走手动估值', href: '/accounts?view=assets#new-asset', action: '登记资产 →' },
    { done: state.txCount > 0, title: '录入首笔流水', why: '手工录入一笔，或用 CSV 批量导入历史', href: '/transactions#new-entry', action: '录入流水 →' },
  ]
  const setupDone = setupSteps.every((step) => step.done)

  // ── 待办证据：本月有账本活动但尚无当月对账凭证的账户 ──────────────────
  const reconciledAccounts = new Set(reconcileLogs.flatMap((log) => {
    const id = reconciliationAccountId(log.detail, currentMonth, log.entityId)
    return id ? [id] : []
  }))
  const accountNameById = new Map(accounts.map((account) => [account.id, account.name]))
  const unreconciledAccounts = [...new Set(monthTxs.map((tx) => tx.accountId))]
    .filter((accountId) => !reconciledAccounts.has(accountId))
    .map((accountId) => accountNameById.get(accountId) ?? '未命名账户')

  // 定投待核对：与定投页同一输入形状（计划 + 当月有效 BUY + 计划日核对证据）
  const investmentPlanInputs: InvestmentPlanInput[] = planRows.map((plan) => ({
    id: plan.id,
    name: plan.name,
    amount: Number(plan.amount),
    currency: plan.currency,
    cadence: plan.cadence,
    scheduleDay: plan.scheduleDay,
    startDate: plan.startDate,
    endDate: plan.endDate,
    status: plan.status,
    endedAt: plan.endedAt,
    accountId: plan.accountId,
    assetIds: plan.assets.map((item) => item.assetId),
  }))
  const investmentPlanBuys: InvestmentPlanBuy[] = monthBuys.map((buy) => ({
    id: buy.id,
    accountId: buy.accountId,
    assetId: buy.assetId,
    amount: Number(buy.amount),
    occurredAt: buy.occurredAt,
    navSource: buy.navSource,
  }))

  const m = state.metrics
  const householdAssets = m.netWorth + state.inTransit
  const accountNames = new Map(accounts.map(({ id, name }) => [id, name]))
  const holdings = state.valued.filter(({ value }) => value !== 0).sort((a, b) => b.value - a.value)
  const householdComposition = [
    { label: '现金', value: m.liquidity.cash, color: C.inkFaint, holdings: holdings.filter(({ asset }) => asset.cls === 'CASH') },
    { label: '投资资产', value: m.liquidity.market, color: C.info, holdings: holdings.filter(({ asset }) => asset.cls !== 'CASH' && isInvestableAsset(asset)) },
    { label: '低流动性资产', value: m.liquidity.illiquid, color: C.violet, holdings: holdings.filter(({ asset }) => asset.cls !== 'CASH' && !isInvestableAsset(asset)) },
    { label: '在途资金', value: state.inTransit, color: C.amber, holdings: [] },
  ].filter(({ value, holdings }) => value !== 0 || holdings.length > 0)
  const wealthChartSeries = compactRecentSeries(series.map((point) => ({
    date: point.date,
    netWorth: point.netWorth,
    investable: point.investable,
    contributions: point.contributions,
  })))

  const primaryGoal = goals[0]

  const tasks = buildOverviewTasks({
    pendingFundPurchases: state.pendingFundPurchases.map((item) => ({
      assetName: state.assets.find((asset) => asset.id === item.assetId)?.name ?? '基金申购',
      amount: item.amount * (state.currencyRates[item.currency as keyof typeof state.currencyRates] ?? 1),
      navDate: item.navDate.toISOString().slice(0, 10),
    })),
    plans: investmentPlanInputs,
    buys: investmentPlanBuys,
    planReviews,
    unreconciledAccounts,
    month: currentMonth,
    now,
  })

  const mergedHoldings = mergePositionsByAsset(state.valued)
    .filter((position) => position.value > 0)
    .sort((a, b) => b.value - a.value)
  const totalHoldingsValue = mergedHoldings.reduce((sum, p) => sum + p.value, 0)
  const totalUnrealized = mergedHoldings.reduce((sum, p) => sum + p.unrealized, 0)
  const totalCost = mergedHoldings.reduce((sum, p) => sum + p.costCny, 0)
  const totalUnrealizedPct = totalCost > 0 ? totalUnrealized / totalCost : null
  const pendingTaskCount = tasks.reduce((sum, task) => sum + task.count, 0)

  return (
    <>
      {!setupDone && (
        <section className="overview-setup" aria-labelledby="overview-setup-title">
          <div className="overview-section-heading">
            <div><h2 id="overview-setup-title">起步清单</h2></div>
          </div>
          <div className="overview-setup-grid">
            {setupSteps.map((step, index) => (
              <div key={step.title} className={step.done ? 'is-done' : undefined}>
                <span className="num">{step.done ? '✓' : String(index + 1).padStart(2, '0')}</span>
                <div><strong>{step.title}</strong><p>{step.why}</p></div>
                {!step.done && <Link href={step.href}>{step.action}</Link>}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Band 1: 统一顶部财富总控台（6 格 KPI + 底部一体化周期归因条，减少分块感） */}
      <div className="overview-command-deck">
        <section className="instrument-kpi-strip" aria-label="家庭资产摘要">
          <div className="instrument-kpi-cell is-hero">
            <ScopeLabel scope="TOTAL_ASSETS" />
            <strong className="num" data-testid="overview-total-assets">{fmtCNY(householdAssets)}</strong>
            <small>含在途资金 · 未扣负债</small>
          </div>
          <div className="instrument-kpi-cell">
            <ScopeLabel scope="NET_WORTH" />
            <strong className="num" data-testid="overview-net-worth">{fmtCNY(state.netWorth)}</strong>
            <small>含房产与长期资产</small>
          </div>
          <div className="instrument-kpi-cell">
            <span>可投资资产</span>
            <strong className="num">{fmtCNY(state.investable)}</strong>
            <small>{mergedHoldings.length} 项持仓 · {accounts.length} 账户</small>
          </div>
          <div className="instrument-kpi-cell">
            <span>持仓未实现盈亏</span>
            <strong className={totalUnrealized >= 0 ? 'num text-up' : 'num text-down'}>
              {fmtCNY(totalUnrealized, { sign: true })}
            </strong>
            <small className={totalUnrealized >= 0 ? 'num text-up' : 'num text-down'}>
              {totalUnrealizedPct != null ? fmtPct(totalUnrealizedPct, { sign: true }) : '—'}
            </small>
          </div>
          <div className="instrument-kpi-cell" data-testid="overview-liabilities">
            <Link href="/accounts">家庭负债 →</Link>
            <strong className="num">{fmtCNY(state.liabilitiesTotal)}</strong>
            <small className="num">负债率 {fmtPct(householdAssets > 0 ? state.liabilitiesTotal / householdAssets : null)}</small>
          </div>
          <div className="instrument-kpi-cell">
            <Link href="/month-close">待核对队列 →</Link>
            <strong className={pendingTaskCount > 0 ? 'num text-amber' : 'num'}>
              {pendingTaskCount} 项
            </strong>
            <small>{pendingTaskCount > 0 ? '基金确认 / 定投 / 对账' : '当前已全部核对'}</small>
          </div>
        </section>

        <OverviewWealthAttribution
          series={series.map((point) => ({
            date: point.date,
            netWorth: point.netWorth,
            contributions: point.contributions,
          }))}
          currentNetWorth={state.netWorth}
        />
      </div>

      {/* Row 2: 净资产走势 × 主目标进度（双卡自然等高，零死区空白） */}
      <div className="overview-cockpit-deck">
        <section className="overview-chart-surface overview-book-trend" aria-labelledby="overview-chart-title">
          <div className="overview-section-heading">
            <h2 id="overview-chart-title">净资产走势</h2>
            <span>截至 {wealthChartSeries.length ? fmtDate(wealthChartSeries[wealthChartSeries.length - 1].date) : '—'}</span>
          </div>
          <WealthChart data={wealthChartSeries} showRange height={216} />
        </section>

        <div className="overview-compact-panel overview-goal-panel">
          <div className="overview-section-heading">
            <div><h2>主目标进度</h2></div>
            <Link href="/goals">目标测算 →</Link>
          </div>
          {!primaryGoal ? <Empty action={{ href: '/goals', label: '建立目标' }}>尚未设定主目标</Empty> : (
            <>
              <div className="overview-goal-main">
                <strong className="num">{fmtPct(primaryGoal.projection.fundedRatio)}</strong>
                <span title={primaryGoal.name}>{primaryGoal.name}</span>
              </div>
              <div className="overview-goal-progress" role="progressbar" aria-label={`${primaryGoal.name} 完成度`} aria-valuenow={Math.min(100, Math.max(0, Math.round(primaryGoal.projection.fundedRatio * 100)))} aria-valuemin={0} aria-valuemax={100}>
                <i style={{ width: `${Math.min(100, Math.max(0, primaryGoal.projection.fundedRatio * 100))}%` }} />
              </div>
              <div className="overview-goal-meta">
                <span>当前资本 <b className="num">{fmtCNY(primaryGoal.current)}</b></span>
                <span>目标 <b className="num">{fmtCNY(primaryGoal.targetAmount)}</b></span>
              </div>
              <p className="overview-goal-note">
                {primaryGoal.metric === 'INVESTABLE' ? '可自由投资口径，含在途资产' : '家庭净资产口径，含长期资产并扣负债'}
                {' · '}预计达成 <b className="num">{targetMonth(primaryGoal.projection.estimatedFireMonths)}</b>
                {' · '}所需月投入 <b className="num">{fmtCNY(primaryGoal.projection.requiredMonthly)}</b>
              </p>
              {goals.length > 1 && <Link className="overview-goal-more" href="/goals">另有 {goals.length - 1} 个既有目标</Link>}
            </>
          )}
        </div>
      </div>

      {/* Row 3: 全宽家庭资产构成（桑基图需要横向空间舒展，避免节点标签重叠） */}
      <section className="overview-compact-panel overview-household-composition" aria-labelledby="overview-household-title">
        <div className="overview-section-heading">
          <h2 id="overview-household-title">家庭资产构成</h2>
          <Link href="/accounts">账户与负债 →</Link>
        </div>
        {householdComposition.length === 0 ? <Empty>暂无家庭资产</Empty> : (
          <>
            <HouseholdCompositionChart
              groups={householdComposition.map(({ label, value, color }) => ({ label, value, color }))}
              assets={householdAssets}
              liabilities={state.liabilitiesTotal}
              netWorth={state.netWorth}
            />
            <div className="overview-asset-groups">
              <div className="overview-asset-group-head" aria-hidden="true">
                <span>资产类别</span><span>占总资产</span><span>金额</span>
              </div>
              {householdComposition.map(({ label, value, color, holdings: positions }) => {
                const values = (
                  <>
                    <span><i style={{ background: color }} />{label}</span>
                    <span className="num">{fmtPct(householdAssets > 0 ? value / householdAssets : null)}</span>
                    <strong className="num">{fmtCNY(value)}</strong>
                  </>
                )
                return positions.length > 0 ? (
                  <details key={label}>
                    <summary className="overview-asset-group-row">{values}</summary>
                    <ul className="overview-asset-group-items">
                      {positions.map((position) => (
                        <li key={`${position.accountId}:${position.assetId}`}>
                          <span>{position.asset.name}</span>
                          <Link href={`/accounts/${position.accountId}`}>{accountNames.get(position.accountId) ?? '查看账户'} →</Link>
                          <strong className="num">{fmtCNY(position.value)}</strong>
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : (
                  <Link key={label} className="overview-asset-group-row" href="/accounts?view=calendar">{values}</Link>
                )
              })}
            </div>
          </>
        )}
      </section>

      {/* Row 4: 核心持仓速览 × 待核对任务（自然等高双栏） */}
      <div className="overview-workbench-deck">
        <section className="overview-compact-panel overview-holdings-tile" aria-labelledby="overview-holdings-title">
          <div className="overview-section-heading">
            <h2 id="overview-holdings-title">核心持仓报价</h2>
            <Link href="/positions">查看全部 {mergedHoldings.length} 项 →</Link>
          </div>
          {mergedHoldings.length === 0 ? (
            <Empty action={{ href: '/transactions', label: '录入第一笔流水' }}>暂无持仓记录</Empty>
          ) : (
            <div className="overview-holdings-scroll">
              <table className="overview-holdings-table">
                <thead>
                  <tr>
                    <th>标的</th>
                    <th className="text-right">市值</th>
                    <th className="text-right">占比</th>
                    <th className="text-right">未实现盈亏</th>
                  </tr>
                </thead>
                <tbody>
                  {mergedHoldings.slice(0, 6).map((position) => {
                    const weight = totalHoldingsValue > 0 ? position.value / totalHoldingsValue : 0
                    return (
                      <tr key={position.assetId}>
                        <td>
                          <Link href={`/positions/${position.assetId}`} className="overview-holding-link">
                            <span>{position.asset.name}</span>
                            <small className="num">{position.asset.symbol}</small>
                          </Link>
                        </td>
                        <td className="num text-right">{fmtCNY(position.value)}</td>
                        <td className="num text-right">
                          <span className="weight-bar-cell">
                            <span>{fmtPct(weight)}</span>
                            <i className="weight-bar-track" aria-hidden="true"><b style={{ width: `${Math.min(100, weight * 100)}%` }} /></i>
                          </span>
                        </td>
                        <td className={position.unrealized >= 0 ? 'num text-right text-up' : 'num text-right text-down'}>
                          {fmtCNY(position.unrealized, { sign: true })}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <aside className="overview-tasks" aria-labelledby="overview-tasks-title">
          <div className="overview-section-heading">
            <div><h2 id="overview-tasks-title">待核对</h2></div>
            {tasks.length > 0 && <span>{pendingTaskCount} 项待核对</span>}
          </div>
          {tasks.length === 0 ? (
            <div className="overview-task-done" role="status">
              <strong>当前没有需要核对的记录</strong>
              <p>目前没有基金份额、到期定投节点或活跃账户需要核对。</p>
              <Link href="/month-close">查看月结中心 →</Link>
            </div>
          ) : (
            <ul className="overview-task-list">
              {tasks.map((task) => (
                <li key={task.key}>
                  <Link href={task.href}>
                    <span className="overview-task-count num" data-task={task.key}>{task.count}</span>
                    <span className="overview-task-body">
                      <strong>{{ FUND_CONFIRMATION: '基金份额待确认', INVESTMENT_PLAN: '定投记录待核对', ACCOUNT_RECONCILIATION: '账户待对账' }[task.key]}</strong>
                      <small>{taskDetail(task)}</small>
                    </span>
                    <span className="overview-task-action">{task.action} →</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <p className="overview-tasks-note">待核对不等于未执行，以平台记录为准。</p>
        </aside>
      </div>

      <ValuationSourceSummary
        items={mergePositionsByAsset(state.valued).map((position) => ({
          priceSource: position.priceSource,
          marketSource: state.quotes.get(position.asset.symbol)?.source,
          value: position.value,
        }))}
      />
    </>
  )
}
