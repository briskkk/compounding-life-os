import Link from 'next/link'
import { getSession } from '@/lib/session'
import { loadEngineState } from '@/lib/queries'
import { prisma } from '@/lib/db'
import { scopedDb } from '@/lib/scoped'
import { PageHeader, SetupScreen, Tag, ReadOnlyNotice } from '@/components/ui'
import { cx, fmtCNY, fmtPct } from '@/lib/format'
import { AssetDomainNav } from '@/components/asset-domain-nav'
import { StrategyTargetEditor } from '@/components/strategy-target-editor'
import { buildPortfolioStrategyAllocation, UNASSIGNED_STRATEGY } from '@/lib/engine/strategy-allocation'

export const dynamic = 'force-dynamic'

function statusLabel(status: 'IN_RANGE' | 'OVER' | 'UNDER'): string {
  if (status === 'OVER') return '高于目标'
  if (status === 'UNDER') return '低于目标'
  return '范围内'
}

export default async function AllocationPage() {
  const ctx = await getSession()
  if (!ctx) return <SetupScreen />
  const db = scopedDb(prisma, ctx)
  const [state, strategyTargets, assets] = await Promise.all([
    loadEngineState(ctx),
    db.strategyTarget.findMany({ orderBy: { name: 'asc' } }),
    db.asset.findMany({ select: { id: true, strategyGroup: true } }),
  ])
  const strategyByAsset = new Map(assets.map((asset) => [asset.id, asset.strategyGroup]))
  const strategyDrift = buildPortfolioStrategyAllocation(state, strategyByAsset, strategyTargets)
  const canWrite = ctx.role !== 'VIEWER'

  const strategyRows = strategyDrift.rows.length > 0 ? [...strategyDrift.rows] : []
  if (!strategyRows.some((row) => row.name === UNASSIGNED_STRATEGY)) {
    strategyRows.push({ name: UNASSIGNED_STRATEGY, currentAmount: 0, currentWeight: 0, targetWeight: 0, tolerance: 0.03, driftWeight: 0, status: 'IN_RANGE' })
  }
  const initial = strategyRows.map((row) => ({
    name: row.name,
    currentPct: row.currentWeight * 100,
    weightPct: Number(((strategyDrift.configured ? row.targetWeight : row.currentWeight) * 100).toFixed(1)),
  }))
  if (!strategyDrift.configured && strategyDrift.currentTotal > 0) {
    const largest = [...initial].sort((a, b) => b.weightPct - a.weightPct)[0]
    if (largest) largest.weightPct = Number((largest.weightPct + 100 - initial.reduce((sum, row) => sum + row.weightPct, 0)).toFixed(1))
  }
  return (
    <div className="page-shell allocation-page">
      <PageHeader title="组合配置目标" right={<Link href="/positions?view=composition#manage-groups" className="allocation-back-link">管理分组 →</Link>} />
      <AssetDomainNav active="allocation" />
      <section className={cx('allocation-status-hero', !strategyDrift.configured && 'is-unconfigured')}>
        <div className="allocation-status-copy"><h2>{!strategyDrift.configured ? '尚未设置自定义组合目标' : strategyDrift.outOfRangeCount === 0 ? '各分组处于目标范围' : `${strategyDrift.outOfRangeCount} 个分组偏离目标`}</h2><p>先在结构分析中分组，再设置全天候组合权重。</p></div>
        <div className="allocation-status-metrics"><div><span>可投资组合</span><strong className="num">{fmtCNY(strategyDrift.currentTotal)}</strong></div><div><span>目标合计</span><strong className="num">{strategyDrift.configured ? fmtPct(strategyDrift.targetTotal) : '待设置'}</strong></div><div><span>待分组</span><strong className="num">{fmtCNY(strategyDrift.rows.find((row) => row.name === UNASSIGNED_STRATEGY)?.currentAmount ?? 0)}</strong></div></div>
      </section>
      <section className="allocation-workbench">
        <div className="allocation-drift-panel"><header><div><h2>当前与目标</h2></div>{strategyDrift.configured && <Tag tone={strategyDrift.outOfRangeCount > 0 ? 'amber' : 'down'}>{strategyDrift.outOfRangeCount > 0 ? '需要核对' : '范围内'}</Tag>}</header><div className="allocation-drift-rows">{strategyRows.map((row) => {
          const scale = Math.max(row.currentWeight, row.targetWeight, 0.01)
          return <div key={row.name} className="allocation-drift-row"><div className="allocation-drift-label"><i style={{ background: row.name === UNASSIGNED_STRATEGY ? '#94a3b8' : '#4776b8' }} /><div><strong>{row.name}</strong><span className="num">{fmtCNY(row.currentAmount)}</span></div></div><div className="allocation-drift-bars"><div><span>当前</span><i style={{ width: `${row.currentWeight / scale * 100}%`, background: '#4776b8' }} /><b className="num">{fmtPct(row.currentWeight)}</b></div><div><span>目标</span><i style={{ width: `${row.targetWeight / scale * 100}%` }} /><b className="num">{strategyDrift.configured ? fmtPct(row.targetWeight) : '—'}</b></div></div><div className={cx('allocation-drift-result', strategyDrift.configured && `is-${row.status.toLowerCase()}`)}><strong className="num">{strategyDrift.configured ? fmtPct(row.driftWeight, { sign: true }) : '—'}</strong><span>{strategyDrift.configured ? statusLabel(row.status) : '未设目标'}</span></div></div>
        })}</div><p className="allocation-scope-note"><span>待确认申购归入所属组；赎回在途归入未分组。</span><span className="ml-2">历史收益按当前分组重算。</span></p></div>
        <aside className="allocation-editor-panel"><header><h2>设置分组目标</h2></header>{canWrite ? <StrategyTargetEditor initial={initial} configured={strategyDrift.configured} tolerancePct={Number(((strategyTargets[0]?.tolerance ?? 0.03) * 100).toFixed(1))} /> : <ReadOnlyNotice what="可以查看偏离，但不能修改目标配置" className="allocation-readonly" />}</aside>
      </section>
    </div>
  )
}
