import { annualized } from './attribution'
import { dateKeyAt } from './watch-market'
import { isReturnObservation, type ValuationGap, type ValuationStatus } from './valuation-status'

export interface PerformancePoint {
  date: string
  netWorth: number
  contributions: number
  valuationStatus?: ValuationStatus
  valuationCoverage?: number | null
  latestValuationDate?: string | null
  valuationGaps?: ValuationGap[]
  /** 按发生顺序排列，资金流将 valueBefore 立即改变 amount。 */
  flowValuations?: { valueBefore: number; amount: number }[]
}

export type PerformancePreset =
  | 'THIS_WEEK'
  | 'THIS_MONTH'
  | 'THIS_YEAR'
  | 'LAST_7_DAYS'
  | 'LAST_30_DAYS'
  | 'LAST_YEAR'
  | 'ALL'

export interface PerformanceRange {
  label: string
  startDate: string
  endDate: string
}

export interface PerformanceCurvePoint {
  date: string
  pct: number | null
  amount: number
  dailyPct: number | null
  dailyAmount: number | null
  returnBaseNetWorth?: number
  returnBasisDate?: string
  /** 区间累计资金加权收益率（Modified Dietz：累计收益 / 区间时间加权平均投入本金）；分母非正或负净值日为空。 */
  mwrPct: number | null
  netWorth: number
  valuationStatus?: ValuationStatus
  valuationCoverage?: number | null
  latestValuationDate?: string | null
  valuationGaps?: ValuationGap[]
}

export type TwrStatus = 'AVAILABLE' | 'NO_OBSERVATION' | 'INVALID_CAPITAL'

export interface PeriodPerformanceResult {
  label: string
  amount: number | null
  pct: number | null
  basisDate: string | null
  twrBasisDate: string | null
  twrAsOfDate: string | null
  twrStatus: TwrStatus
  annualizedPct: number | null
  startDate: string | null
  endDate: string | null
  baseNetWorth: number | null
  endNetWorth: number | null
  baseContributions: number | null
  netFlow: number | null
  curve: PerformanceCurvePoint[]
}

/** 按估值实际所属日期合并实时点；不得把旧交易日估值重标为请求当天。 */
export function upsertPerformancePoint(
  series: PerformancePoint[],
  point: PerformancePoint | null,
): PerformancePoint[] {
  if (!point) return [...series].sort((a, b) => a.date.localeCompare(b.date))
  const next = series.filter((item) => item.date !== point.date)
  next.push(point)
  return next.sort((a, b) => a.date.localeCompare(b.date))
}

const PRESET_LABELS: Record<PerformancePreset, string> = {
  THIS_WEEK: '本周',
  THIS_MONTH: '本月',
  THIS_YEAR: '今年',
  LAST_7_DAYS: '近 7 日',
  LAST_30_DAYS: '近 30 日',
  LAST_YEAR: '近一年',
  ALL: '全部',
}

export function performancePresetOf(value?: string): PerformancePreset | undefined {
  return typeof value === 'string' && Object.hasOwn(PRESET_LABELS, value) ? value as PerformancePreset : undefined
}

function shiftDateKey(key: string, days: number): string {
  const date = new Date(`${key}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

const DAY_MS = 86400000

function dayNumber(date: string): number {
  return Date.parse(`${date}T00:00:00Z`) / DAY_MS
}

/** 把预设周期解析为北京时间自然日区间。 */
export function performancePresetRange(
  preset: PerformancePreset,
  now = new Date(),
  earliestDate?: string,
): PerformanceRange {
  const endDate = dateKeyAt(now)
  let startDate = endDate

  if (preset === 'THIS_WEEK') {
    const weekday = new Date(`${endDate}T00:00:00Z`).getUTCDay()
    startDate = shiftDateKey(endDate, -((weekday + 6) % 7))
  } else if (preset === 'THIS_MONTH') {
    startDate = `${endDate.slice(0, 7)}-01`
  } else if (preset === 'THIS_YEAR') {
    startDate = `${endDate.slice(0, 4)}-01-01`
  } else if (preset === 'LAST_7_DAYS') {
    startDate = shiftDateKey(endDate, -6)
  } else if (preset === 'LAST_30_DAYS') {
    startDate = shiftDateKey(endDate, -29)
  } else if (preset === 'LAST_YEAR') {
    const date = new Date(`${endDate}T00:00:00Z`)
    date.setUTCFullYear(date.getUTCFullYear() - 1)
    startDate = date.toISOString().slice(0, 10)
  } else if (earliestDate) {
    startDate = earliestDate
  }

  return { label: PRESET_LABELS[preset], startDate, endDate }
}

/** 资产详情收益明细默认展示的自然日数（含首尾）。 */
export const ASSET_HISTORY_DETAIL_DAYS = 30

/**
 * 资产详情收益明细的默认区间。
 * 可用历史不少于 30 个自然日时取近 30 日；更短则展示全部可用日。
 * 用户之后点选的本周、本月等预设不经过这里。
 */
export function assetHistoryDetailDefaultRange(
  earliestDate: string,
  latestDate: string,
  today: string,
): PerformanceRange {
  const rolling = performancePresetRange(
    'LAST_30_DAYS',
    new Date(`${today}T12:00:00+08:00`),
    earliestDate || undefined,
  )
  if (!earliestDate || !latestDate) {
    return { label: '近30日', startDate: rolling.startDate, endDate: rolling.endDate }
  }
  const endDate = latestDate < rolling.endDate ? latestDate : rolling.endDate
  const spanDays = Math.round(
    (Date.parse(`${latestDate}T00:00:00Z`) - Date.parse(`${earliestDate}T00:00:00Z`)) / 86400000,
  ) + 1
  if (spanDays < ASSET_HISTORY_DETAIL_DAYS) {
    return { label: '近30日', startDate: earliestDate, endDate }
  }
  const startDate = rolling.startDate < earliestDate ? earliestDate : rolling.startDate
  return { label: '近30日', startDate, endDate }
}

function emptyResult(label: string): PeriodPerformanceResult {
  return {
    label,
    amount: null,
    pct: null,
    basisDate: null,
    twrBasisDate: null,
    twrAsOfDate: null,
    twrStatus: 'NO_OBSERVATION',
    annualizedPct: null,
    startDate: null,
    endDate: null,
    baseNetWorth: null,
    endNetWorth: null,
    baseContributions: null,
    netFlow: null,
    curve: [],
  }
}

/** 有完整时点证据时，资金流之间的每一段独立算收益。 */
function flowLinkedReturn(
  valuations: NonNullable<PerformancePoint['flowValuations']>,
  opening: number,
  ending: number,
  flow: number,
): number | null {
  if (Math.abs(valuations.reduce((sum, item) => sum + item.amount, 0) - flow) >= 0.005) return null
  let capital = opening
  let factor = 1
  for (const { valueBefore, amount } of [...valuations, { valueBefore: ending, amount: 0 }]) {
    if (capital === 0 && valueBefore === 0) {
      capital = amount
      continue
    }
    if (capital <= 0 || valueBefore <= 0) return null
    factor *= valueBefore / capital
    capital = valueBefore + amount
  }
  return Number.isFinite(factor) ? factor - 1 : null
}

/**
 * 任意历史区间收益：
 * - 收益金额 = 期末可投资资产 − 期初可投资资产 − 同期净投入
 * - TWR 优先链接资金流时点估值；仅有日终估值时沿用日度近似，无法建立正净值链时保留金额。
 * - 资金加权收益率 = 区间 Modified Dietz：G(t) / (V₀ + Σ wᵢ(t) · Fᵢ)，
 *   其中 G(t) 为区间累计收益金额，单笔资金流 Fᵢ 按当日中点（tᵢ − 0.5）折算停留天数权重 wᵢ(t) = (t − tᵢ + 0.5) / (t − t₀)；
 *   分母非正或净值为负当日记空，不破坏后续日期。
 *
 * 休市或缺价期间的资产差额留到下一观察日。资金流仍在各自日期计入，
 * 因此独立区间、日历加总和收益率使用同一份可观测损益。
 */
export function performanceBetween(
  series: PerformancePoint[],
  startDate: string,
  endDate: string,
  label = '自定义',
): PeriodPerformanceResult {
  if (!startDate || !endDate || startDate > endDate) return emptyResult(label)

  const points = [...series]
    .filter((point) => point.date <= endDate && Number.isFinite(point.netWorth) && Number.isFinite(point.contributions))
    .sort((a, b) => a.date.localeCompare(b.date))
    .filter((point, index, all) => index === all.length - 1 || point.date !== all[index + 1].date)

  const end = points.at(-1)
  if (!end) return emptyResult(label)

  const beforeStart = points.filter((point) => point.date < startDate).at(-1)
  const firstInRange = points.find((point) => point.date >= startDate)
  if (!firstInRange) return emptyResult(label)
  const base = beforeStart ?? firstInRange
  if (!base || base.date > end.date) return emptyResult(label)

  const baseIndex = points.findIndex((point) => point === base)
  const rangePoints = points.slice(baseIndex)
  const netFlow = end.contributions - base.contributions
  const anchor = points.slice(0, baseIndex + 1).findLast((point) => isReturnObservation(point.valuationStatus)) ?? points[0]
  const baseNetWorth = anchor.netWorth + base.contributions - anchor.contributions
  let observedValue = baseNetWorth
  let capitalBasisDate = base.contributions === anchor.contributions ? anchor.date : base.date
  let cumulativeAmount = 0
  let hasAmount = false
  let cumulativeFactor = 1
  let mwrAnchorDay: number | null = baseNetWorth > 0 ? dayNumber(base.date) : null
  let mwrBaseCapital = baseNetWorth > 0 ? baseNetWorth : 0
  let mwrSumFlow = 0
  let mwrSumWeightedElapsedFlow = 0
  let twrInvalid = false
  let twrBasisDate: string | null = null
  let twrAsOfDate: string | null = null
  const curve: PerformanceCurvePoint[] = [{
    date: base.date,
    pct: 0,
    amount: 0,
    dailyPct: null,
    dailyAmount: null,
    mwrPct: 0,
    netWorth: baseNetWorth,
    valuationStatus: base.valuationStatus,
    valuationCoverage: base.valuationCoverage,
    latestValuationDate: base.latestValuationDate,
    valuationGaps: base.valuationGaps,
  }]

  for (let index = 1; index < rangePoints.length; index++) {
    const previous = rangePoints[index - 1]
    const current = rangePoints[index]
    const flow = current.contributions - previous.contributions
    const observesReturn = isReturnObservation(current.valuationStatus)
    const returnBaseNetWorth = observedValue
    const returnBasisDate = returnBaseNetWorth > 0 ? capitalBasisDate : current.date
    const dailyAmount = observesReturn ? current.netWorth - returnBaseNetWorth - flow : null
    const linked = observesReturn && current.flowValuations?.length
      ? flowLinkedReturn(current.flowValuations, returnBaseNetWorth, current.netWorth, flow)
      : null
    const approximate = dailyAmount != null && returnBaseNetWorth > 0 ? dailyAmount / returnBaseNetWorth : null
    const candidate = current.flowValuations?.length ? linked : approximate
    const factor = candidate == null ? null : 1 + candidate
    const dailyPct = factor != null && factor > 0 && current.netWorth >= 0 && Number.isFinite(factor) ? candidate : null
    if (dailyPct != null) {
      twrBasisDate ??= returnBasisDate
      twrAsOfDate = current.date
      cumulativeFactor *= 1 + dailyPct
      if (!(cumulativeFactor > 0 && Number.isFinite(cumulativeFactor))) twrInvalid = true
    } else if (observesReturn && (
      returnBaseNetWorth < 0 || current.netWorth < 0
      || ((returnBaseNetWorth > 0 || twrAsOfDate != null) && dailyAmount != null && Math.abs(dailyAmount) >= 0.005)
    )) {
      twrInvalid = true
    }
    if (dailyAmount != null || flow !== 0) capitalBasisDate = current.date
    if (dailyAmount == null) {
      observedValue += flow
    } else {
      observedValue = current.netWorth
      cumulativeAmount += dailyAmount
      hasAmount = true
    }
    // 区间 Modified Dietz：累计收益 / (V₀ + Σ ((T - (dᵢ - 0.5)) / T) · Fᵢ)，O(1) 增量维护。
    let mwrPct: number | null = null
    const currentDay = dayNumber(current.date)
    if (mwrAnchorDay == null) {
      const initialCapital = returnBaseNetWorth + flow
      if (initialCapital > 0) {
        mwrAnchorDay = currentDay
        mwrBaseCapital = initialCapital
        if (current.netWorth >= 0) {
          const candidateMwr = cumulativeAmount / mwrBaseCapital
          if (Number.isFinite(candidateMwr)) mwrPct = candidateMwr
        }
      }
    } else {
      const elapsed = currentDay - mwrAnchorDay
      if (flow !== 0) {
        mwrSumFlow += flow
        mwrSumWeightedElapsedFlow += (elapsed - 0.5) * flow
      }
      const mwrDenominator = elapsed > 0
        ? mwrBaseCapital + mwrSumFlow - mwrSumWeightedElapsedFlow / elapsed
        : mwrBaseCapital + mwrSumFlow * 0.5
      if (mwrDenominator > 0 && current.netWorth >= 0 && Number.isFinite(mwrDenominator)) {
        const candidateMwr = cumulativeAmount / mwrDenominator
        if (Number.isFinite(candidateMwr)) mwrPct = candidateMwr
      }
    }
    curve.push({
      date: current.date,
      pct: twrInvalid || twrAsOfDate == null ? null : cumulativeFactor - 1,
      amount: cumulativeAmount,
      dailyPct,
      dailyAmount,
      returnBaseNetWorth,
      returnBasisDate,
      mwrPct,
      netWorth: current.netWorth,
      valuationStatus: current.valuationStatus,
      valuationCoverage: current.valuationCoverage,
      latestValuationDate: current.latestValuationDate,
      valuationGaps: current.valuationGaps,
    })
  }

  const pct = !twrInvalid && twrAsOfDate ? cumulativeFactor - 1 : null
  const elapsedDays = twrBasisDate && twrAsOfDate
    ? (Date.parse(twrAsOfDate) - Date.parse(twrBasisDate)) / 86400000
    : 0
  return {
    label,
    amount: rangePoints.length === 1 ? 0 : hasAmount ? cumulativeAmount : null,
    pct,
    basisDate: base.date,
    twrBasisDate,
    twrAsOfDate: twrInvalid ? null : twrAsOfDate,
    twrStatus: twrInvalid ? 'INVALID_CAPITAL' : twrAsOfDate ? 'AVAILABLE' : 'NO_OBSERVATION',
    annualizedPct: pct == null ? null : annualized(pct, elapsedDays),
    startDate: firstInRange?.date ?? base.date,
    endDate: end.date,
    baseNetWorth,
    endNetWorth: observedValue,
    baseContributions: base.contributions,
    netFlow,
    curve,
  }
}

/** 兼容旧调用：从指定自然日起算至最新快照。 */
export function periodPerformance(
  series: PerformancePoint[],
  start: Date,
  label: string,
): PeriodPerformanceResult {
  const endDate = series.at(-1)?.date
  if (!endDate) return emptyResult(label)
  return performanceBetween(series, dateKeyAt(start), endDate, label)
}
