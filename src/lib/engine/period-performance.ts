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
  pct: number
  amount: number
  dailyPct: number | null
  dailyAmount: number | null
  returnBaseNetWorth?: number
  /** 累计资金加权收益率（Modified Dietz 逐日链式，出入金按当日中点权重 0.5）。 */
  mwrPct: number
  netWorth: number
  valuationStatus?: ValuationStatus
  valuationCoverage?: number | null
  latestValuationDate?: string | null
  valuationGaps?: ValuationGap[]
}

export interface PeriodPerformanceResult {
  label: string
  amount: number | null
  pct: number | null
  basisDate: string | null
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
    startDate: null,
    endDate: null,
    baseNetWorth: null,
    endNetWorth: null,
    baseContributions: null,
    netFlow: null,
    curve: [],
  }
}

/**
 * 任意历史区间收益：
 * - 收益金额 = 期末可投资资产 − 期初可投资资产 − 同期净投入
 * - 收益率 = 每日 (Vd − Vd-1 − Fd) / Vd-1 链式复利（TWR）
 * - 资金加权收益率 = 每日 Modified Dietz：(Vd − Vd-1 − Fd) / (Vd-1 + Fd × 0.5) 链式复利；
 *   流水按当日中午记账取权重 0.5，分母非正当日跳过并沿用前值，非收益观察日与 dailyPct 同样记空。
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
  let cumulativeAmount = 0
  let hasAmount = false
  let cumulativeFactor = 1
  let mwrCumulativeFactor = 1
  let validReturnPeriods = 0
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
    const dailyAmount = observesReturn ? current.netWorth - returnBaseNetWorth - flow : null
    const dailyPct = dailyAmount != null && returnBaseNetWorth > 0 ? dailyAmount / returnBaseNetWorth : null
    if (dailyPct != null && Number.isFinite(dailyPct)) {
      cumulativeFactor *= 1 + dailyPct
      validReturnPeriods += 1
    }
    // Modified Dietz：当日净出入金按日中点（权重 0.5）计入分母；分母非正当日跳过，沿用累计值。
    const mwrDenominator = returnBaseNetWorth + flow * 0.5
    const mwrDailyPct = dailyAmount != null && mwrDenominator > 0 ? dailyAmount / mwrDenominator : null
    if (mwrDailyPct != null && Number.isFinite(mwrDailyPct)) {
      mwrCumulativeFactor *= 1 + mwrDailyPct
    }
    if (dailyAmount == null) {
      observedValue += flow
    } else {
      observedValue = current.netWorth
      cumulativeAmount += dailyAmount
      hasAmount = true
    }
    curve.push({
      date: current.date,
      pct: cumulativeFactor - 1,
      amount: cumulativeAmount,
      dailyPct: dailyPct != null && Number.isFinite(dailyPct) ? dailyPct : null,
      dailyAmount,
      returnBaseNetWorth,
      mwrPct: mwrCumulativeFactor - 1,
      netWorth: current.netWorth,
      valuationStatus: current.valuationStatus,
      valuationCoverage: current.valuationCoverage,
      latestValuationDate: current.latestValuationDate,
      valuationGaps: current.valuationGaps,
    })
  }

  return {
    label,
    amount: rangePoints.length === 1 ? 0 : hasAmount ? cumulativeAmount : null,
    pct: rangePoints.length === 1 ? 0 : validReturnPeriods > 0 ? cumulativeFactor - 1 : null,
    basisDate: base.date,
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
