import { getSession } from '@/lib/session'
import { prisma } from '@/lib/db'
import { scopedDb } from '@/lib/scoped'
import { loadEngineState } from '@/lib/queries'
import { mergePositionsByAsset } from '@/lib/engine/merge'
import { isInvestableAsset } from '@/lib/asset-classification'
import { analyzeTradingBehavior, type BehaviorPricePoint } from '@/lib/engine/behavior-audit'
import { Empty, PageHeader, SetupScreen, Tag } from '@/components/ui/ui'
import { ReviewDomainNav } from '@/components/layout/review-domain-nav'
import { cx, fmtCNY, fmtDate, fmtPct } from '@/lib/format'

export const dynamic = 'force-dynamic'

export default async function BehaviorAuditPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; period?: string; date?: string; step?: string; scope?: string }>
}) {
  const sp = await searchParams
  const ctx = await getSession()
  if (!ctx) return <SetupScreen />
  const db = scopedDb(prisma, ctx)

  const [state, rawTxs] = await Promise.all([
    loadEngineState(ctx),
    db.transaction.findMany({
      where: { voidedAt: null, type: { in: ['BUY', 'SELL'] } },
      include: { asset: true },
      orderBy: { occurredAt: 'asc' },
    }),
  ])

  const symbolToAssetIds = new Map<string, string[]>()
  for (const tx of rawTxs) {
    const ids = symbolToAssetIds.get(tx.asset.symbol) ?? []
    if (!ids.includes(tx.assetId)) ids.push(tx.assetId)
    symbolToAssetIds.set(tx.asset.symbol, ids)
  }
  const mergedPositions = mergePositionsByAsset(state.valued)
    .filter((p) => isInvestableAsset(p.asset) && p.asset.cls !== 'CASH' && p.value > 0)

  const symbols = [...new Set([
    ...symbolToAssetIds.keys(),
    ...mergedPositions.map((p) => p.asset.symbol),
  ])]
  const priceBars = symbols.length > 0
    ? await prisma.priceBar.findMany({
        where: { symbol: { in: symbols } },
        select: { symbol: true, date: true, close: true },
        orderBy: { date: 'asc' },
      })
    : []

  const priceMap = new Map<string, BehaviorPricePoint[]>()
  for (const bar of priceBars) {
    const pt = { date: bar.date.toISOString().slice(0, 10), close: Number(bar.close) }
    for (const aid of symbolToAssetIds.get(bar.symbol) ?? []) {
      const list = priceMap.get(aid) ?? []
      list.push(pt)
      priceMap.set(aid, list)
    }
  }

  const earliestBuyByAsset = new Map<string, string>()
  for (const tx of rawTxs) {
    if (tx.type !== 'BUY' || tx.internal) continue
    const d = tx.occurredAt.toISOString().slice(0, 10)
    if (!earliestBuyByAsset.has(tx.assetId)) earliestBuyByAsset.set(tx.assetId, d)
  }

  const mergedHoldings = mergedPositions.map((p) => ({
      assetId: p.assetId,
      assetName: p.asset.name,
      symbol: p.asset.symbol,
      earliestBuyDate: earliestBuyByAsset.get(p.assetId) ?? null,
      unrealized: p.unrealized,
      unrealizedPct: p.unrealizedPct,
      value: p.value,
    }))

  const audit = analyzeTradingBehavior(
    rawTxs.map((t) => ({
      id: t.id,
      assetId: t.assetId,
      assetName: t.asset.name,
      symbol: t.asset.symbol,
      cls: t.asset.cls,
      type: t.type,
      amount: Number(t.amount),
      fee: Number(t.fee),
      price: t.price != null ? Number(t.price) : null,
      occurredAt: t.occurredAt.toISOString().slice(0, 10),
      internal: t.internal,
    })),
    priceMap,
    mergedHoldings,
    new Date().toISOString().slice(0, 10),
  )

  const dispTone =
    audit.disposition.verdict === 'RUN_WINNERS'
      ? 'down'
      : audit.disposition.verdict === 'HOLD_LOSERS'
        ? 'amber'
        : 'dim'
  const dispLabel =
    audit.disposition.verdict === 'RUN_WINNERS'
      ? '让利润奔跑'
      : audit.disposition.verdict === 'HOLD_LOSERS'
        ? '死扛亏损倾向'
        : audit.disposition.verdict === 'BALANCED'
          ? '持有节奏均衡'
          : '样本不足'

  return (
    <div className="page-shell">
      <PageHeader
        title="投资行为体检"
        description="基于历史买卖与收盘价，诊断买入分位、卖飞成本与处置效应。"
      />
      <ReviewDomainNav active="behavior" params={sp} />

      {/* 顶部行为总评 KPI 仪表条 */}
      <section className="instrument-kpi-strip parallel-kpi-strip" aria-label="行为体检总评">
        <div className="instrument-kpi-cell is-hero">
          <span>低位抄底买入占比</span>
          <strong className="num text-accent">
            {audit.contrarianRatio != null ? fmtPct(audit.contrarianRatio) : '—'}
          </strong>
          <small className="num">
            绿盘日低吸占比 {audit.crashDiscipline.dipBuyRatio != null ? fmtPct(audit.crashDiscipline.dipBuyRatio) : '—'}
          </small>
        </div>
        <div className="instrument-kpi-cell">
          <span>卖出后 30 / 90 日逃顶胜率</span>
          <strong className="num">
            {audit.escapeWinRate30d != null ? fmtPct(audit.escapeWinRate30d) : '—'} / {audit.escapeWinRate90d != null ? fmtPct(audit.escapeWinRate90d) : '—'}
          </strong>
          <small className={cx('num', audit.netSellImpact90Cny >= 0 ? 'text-up' : 'text-down')}>
            {audit.netSellImpact90Cny >= 0 ? '逃顶保护 ' : '卖飞机会成本 '}
            {fmtCNY(Math.abs(audit.netSellImpact90Cny))}
          </small>
        </div>
        <div className="instrument-kpi-cell">
          <span>处置效应诊断</span>
          <strong><Tag tone={dispTone}>{dispLabel}</Tag></strong>
          <small className="num">
            盈利均持 {audit.disposition.winningAvgDays ?? '—'} 天 · 亏损均持 {audit.disposition.losingAvgDays ?? '—'} 天
          </small>
        </div>
        <div className="instrument-kpi-cell">
          <span>主动交易活跃度与费用</span>
          <strong className="num">{audit.activity.totalActiveTrades} 笔</strong>
          <small className="num">
            月均 {audit.activity.avgTradesPerMonth.toFixed(1)} 笔 · 累计手续费 {fmtCNY(audit.activity.totalFees)}
          </small>
        </div>
      </section>

      <div className="behavior-grid">
        {/* 1. 买入温度计 + 大跌日纪律 */}
        <section className="section-panel" aria-labelledby="behavior-buy-title">
          <header>
            <h2 id="behavior-buy-title">买入温度计与大跌日纪律</h2>
            <span className="num">已分析 {audit.analyzedBuys} 笔买入</span>
          </header>
          {audit.analyzedBuys === 0 ? (
            <Empty>暂无具备足够历史收盘价样本的买入记录</Empty>
          ) : (
            <div className="behavior-zones">
              {audit.buyZones.map((z) => (
                <div key={z.zone} className="behavior-zone-row">
                  <div className="behavior-zone-head">
                    <span>{z.label}</span>
                    <span className="num">
                      <b>{fmtPct(z.amountShare)}</b> · {fmtCNY(z.amount)}（{z.count} 笔）
                    </span>
                  </div>
                  <div className="position-pnl-track">
                    <i
                      className={z.zone === 'LOW' ? 'is-down' : z.zone === 'HIGH' ? 'is-up' : 'is-mid'}
                      style={{ width: `${Math.max(2, Math.round(z.amountShare * 100))}%` }}
                    />
                  </div>
                </div>
              ))}
              <div className="behavior-crash-box">
                <div>
                  <span>标的当日大跌（≤ -2%）时的逆势加仓</span>
                  <strong className="num text-up">{audit.crashDiscipline.crashBuyCount} 笔 · {fmtCNY(audit.crashDiscipline.crashBuyAmount)}</strong>
                </div>
                <div>
                  <span>标的当日大跌（≤ -2%）时的恐慌卖出</span>
                  <strong className="num text-down">{audit.crashDiscipline.crashSellCount} 笔 · {fmtCNY(audit.crashDiscipline.crashSellAmount)}</strong>
                </div>
              </div>
            </div>
          )}
        </section>

        {/* 2. 卖出后 30/90 日跟踪 */}
        <section className="section-panel" aria-labelledby="behavior-sell-title">
          <header>
            <h2 id="behavior-sell-title">卖出后 30 / 90 日跟踪（卖飞 vs 逃顶）</h2>
            <span className="num">已跟踪 {audit.analyzedSells} 笔卖出</span>
          </header>
          {audit.analyzedSells === 0 ? (
            <Empty>暂无可回溯卖出后收盘价的卖出记录</Empty>
          ) : (
            <div className="behavior-sell-body">
              <div className="behavior-sell-summary">
                <div>
                  <span>卖出后 30 日均涨跌</span>
                  <strong className={cx('num', (audit.avgPostSell30dPct ?? 0) > 0 ? 'text-up' : 'text-down')}>
                    {audit.avgPostSell30dPct != null ? fmtPct(audit.avgPostSell30dPct, { sign: true }) : '—'}
                  </strong>
                </div>
                <div>
                  <span>卖出后 90 日均涨跌</span>
                  <strong className={cx('num', (audit.avgPostSell90dPct ?? 0) > 0 ? 'text-up' : 'text-down')}>
                    {audit.avgPostSell90dPct != null ? fmtPct(audit.avgPostSell90dPct, { sign: true }) : '—'}
                  </strong>
                </div>
              </div>
              <div className="behavior-cases">
                <div>
                  <h3>历史卖飞 Top 5（卖出后继续大涨）</h3>
                  {audit.missedGainsTop.length === 0 ? <p className="position-insights-empty">暂无明显卖飞案例</p> : (
                    <ul>
                      {audit.missedGainsTop.map((c) => (
                        <li key={c.id}>
                          <span>
                            {c.assetName}
                            <small className="num">{fmtDate(c.sellDate)} · 卖 {fmtCNY(c.sellAmount)}</small>
                          </span>
                          <Tag tone="up">
                            {c.after90Pct != null ? `90日 ${fmtPct(c.after90Pct, { sign: true })}` : `30日 ${fmtPct(c.after30Pct, { sign: true })}`}
                          </Tag>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <div>
                  <h3>历史逃顶 Top 5（卖出后显著回落）</h3>
                  {audit.bestEscapesTop.length === 0 ? <p className="position-insights-empty">暂无明显逃顶案例</p> : (
                    <ul>
                      {audit.bestEscapesTop.map((c) => (
                        <li key={c.id}>
                          <span>
                            {c.assetName}
                            <small className="num">{fmtDate(c.sellDate)} · 卖 {fmtCNY(c.sellAmount)}</small>
                          </span>
                          <Tag tone="down">
                            {c.after90Pct != null ? `90日 ${fmtPct(c.after90Pct, { sign: true })}` : `30日 ${fmtPct(c.after30Pct, { sign: true })}`}
                          </Tag>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>
          )}
        </section>
      </div>

      {/* 3. 处置效应说明 + 持有期与盈利胜率分布 */}
      <section className="section-panel" aria-labelledby="behavior-duration-title">
        <header>
          <h2 id="behavior-duration-title">持有期胜率与处置效应</h2>
          <span title={audit.disposition.summary}>
            {audit.activity.busiestMonth ? `最活跃月份 ${audit.activity.busiestMonth.month}（${audit.activity.busiestMonth.count} 笔）` : '验证长期持有对胜率的影响'}
          </span>
        </header>
        <p className="behavior-disposition-note">{audit.disposition.summary}</p>
        <div className="overview-holdings-scroll">
          <table className="overview-holdings-table">
            <thead>
              <tr>
                <th>持仓周期</th>
                <th className="text-right">标的数</th>
                <th className="text-right">当前市值</th>
                <th className="text-right">盈利胜率</th>
                <th className="text-right">平均未实现收益率</th>
              </tr>
            </thead>
            <tbody>
              {audit.durationBuckets.map((b) => (
                <tr key={b.label}>
                  <td><strong>{b.label}</strong></td>
                  <td className="num text-right">{b.count} 项</td>
                  <td className="num text-right">{fmtCNY(b.totalValue)}</td>
                  <td className="num text-right">
                    {b.winRate != null ? (
                      <span className="weight-bar-cell">
                        <span>{fmtPct(b.winRate)}</span>
                        <i className="weight-bar-track" aria-hidden="true"><b style={{ width: `${Math.round(b.winRate * 100)}%` }} /></i>
                      </span>
                    ) : '—'}
                  </td>
                  <td className={cx('num text-right', (b.avgReturnPct ?? 0) >= 0 ? 'text-up' : 'text-down')}>
                    {b.avgReturnPct != null ? fmtPct(b.avgReturnPct, { sign: true }) : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}
