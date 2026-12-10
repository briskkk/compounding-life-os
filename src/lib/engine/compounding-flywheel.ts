/**
 * 复利飞轮引擎（纯函数）：
 * 从账本快照与主目标参数派生：
 * 1) 近 12 月账本真实外部净投入节奏；
 * 2) 逐年「累计本金 vs 复利收益」轨迹与复利拐点年份（钱生钱首次超过人赚钱）；
 * 3) 5 级财富自由台阶进度；
 * 4) 历史净资产里程碑首次突破日期与耗时天数。
 */

export interface FlywheelSnapshot {
  date: string
  netWorth: number
  contributions: number
}

export interface LedgerPace {
  monthsCovered: number
  totalNetInflow: number
  monthlyAverage: number
  startDate: string | null
  endDate: string | null
}

export interface CompoundingYearPoint {
  year: number
  label: string
  principal: number
  compoundingGain: number
  total: number
  annualContribution: number
  annualExpectedGain: number
}

export interface CompoundingTrajectory {
  points: CompoundingYearPoint[]
  crossoverYear: number | null
  crossoverAgeYears: number | null
}

export interface FreedomLevel {
  level: number
  title: string
  subtitle: string
  target: number
  ratio: number
  achieved: boolean
  estimatedYear: number | null
}

export interface WealthMilestone {
  amount: number
  label: string
  reachedDate: string | null
  daysSincePrevious: number | null
}

export function computeLedgerPace(series: FlywheelSnapshot[]): LedgerPace {
  if (series.length < 2) {
    return { monthsCovered: 0, totalNetInflow: 0, monthlyAverage: 0, startDate: null, endDate: null }
  }
  const latest = series[series.length - 1]
  const [y, m, d] = latest.date.split('-').map(Number)
  const cutoffDate = new Date(Date.UTC(y - 1, (m || 1) - 1, d || 1)).toISOString().slice(0, 10)
  let base = series[0]
  for (const pt of series) {
    if (pt.date <= cutoffDate) base = pt
    else break
  }
  const ms = new Date(`${latest.date}T00:00:00Z`).getTime() - new Date(`${base.date}T00:00:00Z`).getTime()
  const monthsCovered = Math.max(1, Math.round(ms / (30.4375 * 86_400_000)))
  const totalNetInflow = latest.contributions - base.contributions
  return {
    monthsCovered,
    totalNetInflow,
    monthlyAverage: totalNetInflow / monthsCovered,
    startDate: base.date,
    endDate: latest.date,
  }
}

export function computeCompoundingCurve(params: {
  currentCapital: number
  monthlyContribution: number
  annualReturn: number
  horizonYears: number
  startYear: number
}): CompoundingTrajectory {
  const years = Math.max(3, Math.min(30, Math.round(params.horizonYears)))
  const r = Math.max(0, params.annualReturn)
  const annualContrib = Math.max(0, params.monthlyContribution) * 12
  const points: CompoundingYearPoint[] = []

  let total = Math.max(0, params.currentCapital)
  let principal = total
  let crossoverYear: number | null = null
  let crossoverAgeYears: number | null = null

  for (let i = 0; i <= years; i++) {
    const year = params.startYear + i
    const annualExpectedGain = total * r
    if (crossoverYear == null && annualContrib > 0 && annualExpectedGain >= annualContrib) {
      crossoverYear = year
      crossoverAgeYears = i
    }
    points.push({
      year,
      label: `${year}`,
      principal: Math.round(principal),
      compoundingGain: Math.max(0, Math.round(total - principal)),
      total: Math.round(total),
      annualContribution: Math.round(annualContrib),
      annualExpectedGain: Math.round(annualExpectedGain),
    })
    total = total * (1 + r) + annualContrib
    principal += annualContrib
  }

  return { points, crossoverYear, crossoverAgeYears }
}

function estimateYearToReach(
  current: number,
  target: number,
  monthlyContribution: number,
  annualReturn: number,
  startYear: number,
): number | null {
  if (current >= target) return startYear
  const annualContrib = Math.max(0, monthlyContribution) * 12
  const r = Math.max(0, annualReturn)
  if (annualContrib <= 0 && r <= 0) return null
  let balance = Math.max(0, current)
  for (let y = 1; y <= 60; y++) {
    balance = balance * (1 + r) + annualContrib
    if (balance >= target) return startYear + y
  }
  return null
}

export function computeFreedomLevels(params: {
  currentCapital: number
  targetAmount: number
  annualSpend: number | null
  monthlyContribution: number
  annualReturn: number
  startYear: number
}): FreedomLevel[] {
  const inferredAnnualSpend =
    params.annualSpend && params.annualSpend > 0
      ? params.annualSpend
      : Math.max(60_000, Math.round((params.targetAmount * 0.04) / 10_000) * 10_000)

  const levels: Array<{ title: string; subtitle: string; target: number }> = [
    { title: '应急安全垫', subtitle: '覆盖 1 年家庭核心支出', target: inferredAnnualSpend },
    { title: '缓冲保障期', subtitle: '覆盖 3 年无工作生活费', target: inferredAnnualSpend * 3 },
    { title: '半自由台阶', subtitle: '相当于目标的 40%，复利显著提速', target: Math.max(inferredAnnualSpend * 6, Math.round(params.targetAmount * 0.4)) },
    { title: '标准财务自由', subtitle: '25 倍年支出（4% 安全提取基准）', target: Math.max(inferredAnnualSpend * 25, Math.round(params.targetAmount * 0.8)) },
    { title: '丰裕目标', subtitle: '达到当前设定的主目标金额', target: Math.max(params.targetAmount, inferredAnnualSpend * 25) },
  ]

  return levels.map((item, idx) => {
    const ratio = item.target > 0 ? Math.min(1, Math.max(0, params.currentCapital / item.target)) : 0
    const achieved = params.currentCapital >= item.target
    return {
      level: idx + 1,
      title: item.title,
      subtitle: item.subtitle,
      target: item.target,
      ratio,
      achieved,
      estimatedYear: achieved
        ? null
        : estimateYearToReach(
            params.currentCapital,
            item.target,
            params.monthlyContribution,
            params.annualReturn,
            params.startYear,
          ),
    }
  })
}

const MILESTONE_STEPS = [
  { amount: 500_000, label: '50 万' },
  { amount: 1_000_000, label: '100 万' },
  { amount: 2_000_000, label: '200 万' },
  { amount: 3_000_000, label: '300 万' },
  { amount: 5_000_000, label: '500 万' },
  { amount: 10_000_000, label: '1,000 万' },
]

export function computeWealthMilestones(series: FlywheelSnapshot[]): WealthMilestone[] {
  if (series.length === 0) return []
  const maxWorth = Math.max(...series.map((p) => p.netWorth))
  // 展示所有已突破的里程碑 + 下一个尚未突破的目标里程碑
  const relevant = MILESTONE_STEPS.filter((m, idx) => {
    if (m.amount <= maxWorth) return true
    const prev = MILESTONE_STEPS[idx - 1]
    return !prev || prev.amount <= maxWorth
  })

  let prevDateMs: number | null = null
  return relevant.map((step) => {
    const hit = series.find((p) => p.netWorth >= step.amount)
    if (!hit) {
      return { amount: step.amount, label: step.label, reachedDate: null, daysSincePrevious: null }
    }
    const curMs = new Date(`${hit.date}T00:00:00Z`).getTime()
    const days = prevDateMs != null ? Math.max(0, Math.round((curMs - prevDateMs) / 86_400_000)) : null
    prevDateMs = curMs
    return { amount: step.amount, label: step.label, reachedDate: hit.date, daysSincePrevious: days }
  })
}
