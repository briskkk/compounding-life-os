import { roundMoney } from './ledger'
import { strategyName } from './strategy-allocation'

export type StrategyDayStatus = 'market' | 'nav' | 'estimate' | 'simulated' | 'cash' | 'manual' | 'waiting-nav' | 'missing' | 'market-closed' | 'suspended' | 'next-session'

export interface StrategyDayHolding {
  id: string
  name: string
  symbol: string
  value: number
  pnl: number | null
  pct: number | null
  status: StrategyDayStatus
  closed: boolean
  pendingPurchase?: boolean
  pendingReturnGap?: boolean
}

export interface StrategyDayGroup {
  name: string
  value: number
  weight: number
  pnl: number | null
  pct: number | null
  partial: boolean
  estimated: boolean
  simulated: boolean
  holdings: StrategyDayHolding[]
}

type Contribution = { group?: string; holding: StrategyDayHolding; baseline: number | null }

export interface GroupDayReturn {
  name: string
  amount: number | null
  pct: number | null
  partial: boolean
}

export function summarizeStrategyDay(
  contributions: Contribution[],
  portfolioPnl: number | null,
  groupReturns?: GroupDayReturn[],
) {
  const returnsByName = new Map(groupReturns?.map((item) => [item.name, item]))
  const byGroup = new Map<string, Contribution[]>()
  for (const contribution of contributions) {
    const name = strategyName(contribution.group)
    const members = byGroup.get(name) ?? []
    members.push(contribution)
    byGroup.set(name, members)
  }

  const groups: StrategyDayGroup[] = [...byGroup].map(([name, members]) => {
    const holdings = members.map(({ holding }) => holding)
    const observed = members.filter(({ holding }) => holding.pnl != null)
    const groupReturn = returnsByName.get(name)
    const partial = groupReturn?.partial === true
      || holdings.some(({ status, pendingReturnGap }) => status === 'waiting-nav' || status === 'missing' || status === 'manual' || status === 'suspended' || pendingReturnGap === true)
    const amount = portfolioPnl != null && observed.length > 0
      ? roundMoney(observed.reduce((sum, { holding }) => sum + (holding.pnl ?? 0), 0))
      : null
    const baseline = observed.reduce((sum, member) => sum + (member.baseline ?? 0), 0)
    return {
      name,
      value: roundMoney(holdings.reduce((sum, holding) => sum + holding.value, 0)),
      weight: 0,
      pnl: groupReturns ? groupReturn?.amount ?? null : amount,
      pct: groupReturns ? groupReturn?.pct ?? null : amount != null && baseline > 0 ? amount / baseline : null,
      partial,
      estimated: holdings.some(({ status }) => status === 'estimate'),
      simulated: holdings.some(({ status }) => status === 'simulated'),
      holdings: holdings.sort((a, b) =>
        (b.pnl == null ? -1 : Math.abs(b.pnl)) - (a.pnl == null ? -1 : Math.abs(a.pnl))
        || b.value - a.value || a.name.localeCompare(b.name, 'zh-CN')),
    }
  }).sort((a, b) => b.value - a.value || a.name.localeCompare(b.name, 'zh-CN'))
  const total = roundMoney(groups.reduce((sum, group) => sum + group.value, 0))
  const groupedPnl = groups.reduce((sum, group) => sum + (group.pnl ?? 0), 0)
  for (const group of groups) group.weight = total > 0 ? group.value / total : 0
  return { groups, total, unallocatedPnl: portfolioPnl == null ? null : roundMoney(portfolioPnl - groupedPnl) }
}
