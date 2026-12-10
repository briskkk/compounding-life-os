import { getSession } from '@/lib/session'
import { loadEngineState } from '@/lib/queries'
import { prisma } from '@/lib/db'
import { scopedDb } from '@/lib/scoped'
import { SetupScreen } from '@/components/ui/ui'
import { fmtCNY, fmtPct } from '@/lib/format'
import { AssetDomainNav } from '@/components/layout/asset-domain-nav'
import { StrategyTargetEditor, type StrategyAllocationRow } from '@/components/planning/strategy-target-editor'
import { buildPortfolioStrategyAllocation, UNASSIGNED_STRATEGY } from '@/lib/engine/strategy-allocation'
import styles from './allocation.module.css'

export const dynamic = 'force-dynamic'

function AllocationBand({
  label,
  rows,
  weightKey,
  empty,
}: {
  label: string
  rows: StrategyAllocationRow[]
  weightKey: 'currentWeight' | 'targetWeight'
  empty: string
}) {
  const segments = rows.filter((row) => row[weightKey] > 0)
  return (
    <div className={styles.band}>
      <span className={styles.bandLabel}>{label}</span>
      <div className={styles.track}>
        {segments.length === 0 ? <span className={styles.empty}>{empty}</span> : segments.map((row) => {
          const weight = row[weightKey]
          const text = `${row.name} ${fmtPct(weight)}`
          return (
            <div
              key={row.name}
              className={styles.segment}
              data-color={row.color}
              style={{ width: `${weight * 100}%` }}
              title={text}
            >
              <span>{text}</span>
            </div>
          )
        })}
      </div>
    </div>
  )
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
  const allocation = buildPortfolioStrategyAllocation(state, strategyByAsset, strategyTargets)
  const rows: StrategyAllocationRow[] = allocation.rows.map((row, index) => ({
    ...row,
    color: row.name === UNASSIGNED_STRATEGY ? undefined : index % 7,
  }))
  if (!rows.some((row) => row.name === UNASSIGNED_STRATEGY)) {
    rows.push({
      name: UNASSIGNED_STRATEGY,
      currentAmount: 0,
      currentWeight: 0,
      targetWeight: 0,
      tolerance: 0.03,
      driftWeight: 0,
      status: 'IN_RANGE',
    })
  }
  const status = !allocation.configured
    ? '尚未设置组合目标'
    : allocation.outOfRangeCount > 0
      ? `${allocation.outOfRangeCount} 个分组超出容忍带`
      : '各分组处于目标范围'

  return (
    <StrategyTargetEditor
      key={ctx.familyId}
      rows={rows}
      configured={allocation.configured}
      hasHoldings={allocation.currentTotal > 0}
      tolerancePct={((strategyTargets[0]?.tolerance ?? 0.03) * 100).toFixed(1)}
      canWrite={ctx.role !== 'VIEWER'}
    >
      <AssetDomainNav active="allocation" />
      <section className={styles.overview} aria-label="配置概览">
        <div className={styles.summary}>
          <strong data-alert={allocation.outOfRangeCount > 0}>{status}</strong>
          <span>可投资组合 <b className="num">{fmtCNY(allocation.currentTotal)}</b></span>
          {allocation.configured && <span>目标合计 <b className="num">{fmtPct(allocation.targetTotal)}</b></span>}
        </div>
        <div className={styles.bands} aria-hidden="true" data-testid="allocation-bands">
          <AllocationBand label="当前配置" weightKey="currentWeight" rows={rows} empty="暂无可投资资产" />
          <AllocationBand label="目标配置" weightKey="targetWeight" rows={rows} empty="设置目标后显示" />
          <div className={styles.band}>
            <div className={styles.axis}>{['0%', '25%', '50%', '75%', '100%'].map((tick) => <span key={tick}>{tick}</span>)}</div>
          </div>
        </div>
      </section>
    </StrategyTargetEditor>
  )
}
