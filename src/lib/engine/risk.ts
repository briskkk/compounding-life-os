// 组合风险指标：最大回撤 / 年化波动率 / 夏普比率
// 输入为 TWR 曲线（period-performance 的 curve），与历史收益同口径、同区间。

import { annualized } from './attribution'

export interface RiskCurvePoint {
  date: string // YYYY-MM-DD
  pct: number | null // 区间累计收益率（相对期初基准）
  dailyPct: number | null // 当日收益率；期初基准点为 null
  returnBasisDate?: string
}

export interface RiskMetrics {
  maxDrawdown: number | null // 负值，如 -0.182；曲线单调上行时为 0
  volatility: number | null // 年化波动率（日收益样本标准差 × √252）
  sharpe: number | null // （年化收益 − 无风险利率）/ 年化波动率
}

const TRADING_DAYS = 252

/** 无风险利率假设：约等于国内货币基金/短债年化，用于夏普比率 */
export const RISK_FREE_ANNUAL = 0.02

export function riskMetrics(curve: RiskCurvePoint[], riskFreeAnnual: number = RISK_FREE_ANNUAL): RiskMetrics {
  const empty: RiskMetrics = { maxDrawdown: null, volatility: null, sharpe: null }
  const ending = curve.at(-1)
  if (curve.length < 2 || ending?.pct == null) return empty
  const validCurve = curve.filter((point): point is RiskCurvePoint & { pct: number } => point.pct != null)
  if (validCurve.length < 2 || validCurve.some(({ pct }) => pct <= -1 || !Number.isFinite(pct))) return empty

  // 最大回撤：累计净值曲线（1 + pct）相对历史峰值的最大跌幅
  let peak = 1
  let maxDrawdown = 0
  for (const point of validCurve) {
    const level = 1 + point.pct
    if (level > peak) peak = level
    const drawdown = level / peak - 1
    if (drawdown < maxDrawdown) maxDrawdown = drawdown
  }

  // 年化波动率：有效日收益的样本标准差 × √252
  const dailyReturns = curve.map((point) => point.dailyPct).filter((r): r is number => r != null && Number.isFinite(r))
  if (dailyReturns.length < 2) return { maxDrawdown, volatility: null, sharpe: null }
  const mean = dailyReturns.reduce((sum, r) => sum + r, 0) / dailyReturns.length
  const variance = dailyReturns.reduce((sum, r) => sum + (r - mean) ** 2, 0) / (dailyReturns.length - 1)
  const volatility = Math.sqrt(variance) * Math.sqrt(TRADING_DAYS)

  // 夏普与年化 TWR 使用首末有效观察的时间边界。
  const firstReturn = curve.find((point) => point.dailyPct != null)!
  const lastReturn = curve.findLast((point) => point.dailyPct != null)!
  const startDate = firstReturn.returnBasisDate ?? curve[0].date
  const days = (Date.parse(lastReturn.date) - Date.parse(startDate)) / 86400000
  const annualizedReturn = annualized(ending.pct, days)
  const sharpe = annualizedReturn != null && volatility > 0
    ? (annualizedReturn - riskFreeAnnual) / volatility
    : null
  return { maxDrawdown, volatility, sharpe }
}
