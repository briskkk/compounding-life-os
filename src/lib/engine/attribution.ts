// 收益归因：把净资产变动拆成「净投入」与「投资收益」
// TWR（时间加权）消除出入金影响；XIRR 给出资金加权年化
import type { AssetClass, TxInput } from './types'
import { dateKeyAt } from './watch-market'

const DAY = 86400000
const dayKey = (d: Date) => Math.floor(d.getTime() / DAY)

type AttributionTx = TxInput & {
  id?: string
  settleOfId?: string | null
  assetClass?: AssetClass
}

function settledTradeIds(txs: AttributionTx[]): Set<string> {
  return new Set(
    txs
      .filter((tx) => !tx.voidedAt && tx.settleOfId)
      .map((tx) => tx.settleOfId!),
  )
}

function externalCashFlows(
  txs: AttributionTx[],
  basis: 'beijing' | 'market',
  select: (tx: AttributionTx) => boolean = () => true,
) {
  const settled = settledTradeIds(txs)
  return txs.flatMap((tx) => {
    if (tx.internal || tx.voidedAt || !select(tx)) return []
    const standalone = (basis === 'market' || tx.assetClass === 'GOLD')
      && (tx.id == null || !settled.has(tx.id))
    let amount = 0
    if (tx.type === 'DEPOSIT') amount = tx.amount
    else if (tx.type === 'WITHDRAW') amount = -tx.amount
    else if (standalone && (tx.type === 'BUY' || tx.type === 'SELL')) {
      const gross = tx.amount > 0 ? tx.amount : (tx.quantity ?? 0) * (tx.price ?? 0)
      amount = tx.type === 'BUY' ? gross + tx.fee : -(gross - tx.fee)
    }
    return amount === 0 ? [] : [{ tx, amount }]
  })
}

/** 投入为正，回收为负。市场交易日回放纳入无现金结算的买卖。 */
export function dailyNetFlows(
  txs: AttributionTx[],
  rate: (currency: string, date: Date) => number = () => 1,
  basis: 'beijing' | 'market' = 'beijing',
): Map<number, number> {
  const flows = new Map<number, number>()
  for (const { tx, amount } of externalCashFlows(txs, basis)) {
    const date = basis === 'market' ? tx.occurredAt : new Date(`${dateKeyAt(tx.occurredAt)}T00:00:00Z`)
    const value = amount * rate(tx.currency ?? 'CNY', date)
    if (Math.abs(value) >= 0.000001) {
      const key = dayKey(date)
      flows.set(key, (flows.get(key) ?? 0) + value)
    }
  }
  return flows
}

/** 累计净投入曲线 */
export function cumulativeContributions(dates: Date[], flows: Map<number, number>): number[] {
  let cum = 0
  return dates.map((d) => {
    cum += flows.get(dayKey(d)) ?? 0
    return cum
  })
}

export interface TwrPoint {
  date: Date
  dailyReturn: number
  cumulative: number
}

export interface WealthPointLike {
  date: Date
  netWorth: number
}

/** 时间加权收益率：r_d = (V_d − V_{d−1} − F_d) / V_{d−1}，逐日链式复利 */
export function twrSeries(points: WealthPointLike[], flows: Map<number, number>): TwrPoint[] {
  const out: TwrPoint[] = []
  let cum = 1
  for (let i = 0; i < points.length; i++) {
    const prev = i > 0 ? points[i - 1].netWorth : 0
    const flow = flows.get(dayKey(points[i].date)) ?? 0
    const r = prev > 0 ? (points[i].netWorth - prev - flow) / prev : 0
    cum *= 1 + r
    out.push({ date: points[i].date, dailyReturn: r, cumulative: cum - 1 })
  }
  return out
}

/** 累计收益年化（按实际天数） */
export function annualized(cumulative: number, days: number): number | null {
  if (days <= 0 || cumulative <= -1) return null
  const result = Math.pow(1 + cumulative, 365 / days) - 1
  return Number.isFinite(result) ? result : null
}

export interface XirrFlow {
  date: Date
  amount: number // 投入为负，回收/终值为正
}

/** XIRR：求解 Σ cfᵢ/(1+r)^tᵢ = 0（二分法），无可行解返回 null */
export function xirr(flows: XirrFlow[], terminalValue: number, terminalDate: Date): number | null {
  const cf = [...flows, { date: terminalDate, amount: terminalValue }]
  if (!cf.some(({ amount }) => amount > 0) || !cf.some(({ amount }) => amount < 0)
    || !flows.some(({ date }) => date < terminalDate) || flows.some(({ date }) => date > terminalDate)) return null
  const t0 = cf.reduce((min, f) => Math.min(min, f.date.getTime()), cf[0].date.getTime())
  const years = (d: Date) => (d.getTime() - t0) / (365 * DAY)
  const npv = (r: number) => cf.reduce((s, f) => s + f.amount / Math.pow(1 + r, years(f.date)), 0)
  let lo = -0.9999
  let hi = 10
  const nlo = npv(lo)
  const nhi = npv(hi)
  if (!Number.isFinite(nlo) || !Number.isFinite(nhi) || nlo * nhi > 0) return null
  for (let i = 0; i < 120; i++) {
    const mid = (lo + hi) / 2
    const n = npv(mid)
    if (Math.abs(n) < 1e-7) return mid
    if (nlo * n < 0) hi = mid
    else lo = mid
  }
  return (lo + hi) / 2
}

/** 先识别完整账本中的结算关系，再选择期间现金流；XIRR 使用原始发生时刻。 */
export function xirrFlowsFromTxs(
  txs: AttributionTx[],
  rate: (currency: string, date: Date) => number = () => 1,
  options: {
    basis?: 'beijing' | 'market'
    select?: (tx: AttributionTx) => boolean
    actualDate?: (tx: AttributionTx) => Date
  } = {},
): XirrFlow[] {
  return externalCashFlows(txs, options.basis ?? 'beijing', options.select)
    .map(({ tx, amount }) => {
      const date = options.actualDate?.(tx) ?? tx.occurredAt
      return { date, amount: -amount * rate(tx.currency ?? 'CNY', date) }
    })
    .filter(({ amount }) => Math.abs(amount) >= 0.000001)
    .sort((a, b) => a.date.getTime() - b.date.getTime())
}
