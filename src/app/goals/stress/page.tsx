import { getSession } from '@/lib/session'
import { loadEngineState, loadSavingsOverview } from '@/lib/queries'
import { mergePositionsByAsset } from '@/lib/engine/merge'
import { isInvestableAsset } from '@/lib/asset-classification'
import { PageHeader, SetupScreen } from '@/components/ui/ui'
import { GoalDomainNav } from '@/components/layout/goal-domain-nav'
import { StressLabClient } from '@/components/goals/stress-lab-client'

export const dynamic = 'force-dynamic'

export default async function StressLabPage() {
  const ctx = await getSession()
  if (!ctx) return <SetupScreen />

  const [state, savings] = await Promise.all([
    loadEngineState(ctx),
    loadSavingsOverview(ctx),
  ])

  const holdings = mergePositionsByAsset(state.valued)
    .filter((p) => p.value > 0)
    .map((p) => ({
      assetId: p.assetId,
      name: p.asset.name,
      symbol: p.asset.symbol,
      cls: p.asset.cls,
      currency: p.asset.currency,
      valueCny: p.value,
      investable: isInvestableAsset(p.asset),
    }))

  const defaultMonthlyExpense =
    savings.current.spending > 0 ? Math.round(savings.current.spending) : 15_000

  return (
    <div className="page-shell">
      <PageHeader
        title="黑天鹅压力实验室"
        description="将历史危机映射到当前持仓，测算极端回撤与现金安全垫。"
      />
      <GoalDomainNav active="stress" />
      <StressLabClient
        holdings={holdings}
        liabilities={state.liabilitiesTotal}
        cashCny={state.metrics.liquidity.cash}
        defaultMonthlyExpense={defaultMonthlyExpense}
      />
    </div>
  )
}
