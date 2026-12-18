// 中国场外基金开放日基线：以上交所年度休市公告为可复核来源。
// 2024: https://www.sse.com.cn/disclosure/announcement/general/c/c_20231226_5733939.shtml
// 2025: https://www.sse.com.cn/disclosure/dealinstruc/closed/c/c_20241223_10767110.shtml
// 2026: https://www.sse.com.cn/disclosure/announcement/general/c/c_20251222_10802507.shtml
// 2027: 依据《国务院办公厅关于2027年部分节假日安排的通知》（国办发明电〔2026〕10号）及上交所周末固定休市规则预置，待上交所年度公告发布后复核。
// 基金公司仍可能因境外市场或自身安排暂停申赎；此表只替代“仅跳周末”的通用基线。
import { dateKeyAt } from './watch-market'

export const CHINA_TRADING_CALENDAR_MIN_YEAR = 2024
export const CHINA_TRADING_CALENDAR_MAX_YEAR = 2027

const CLOSED_RANGES = [
  ['2024-01-01', '2024-01-01'],
  ['2024-02-09', '2024-02-17'],
  ['2024-04-04', '2024-04-06'],
  ['2024-05-01', '2024-05-05'],
  ['2024-06-10', '2024-06-10'],
  ['2024-09-15', '2024-09-17'],
  ['2024-10-01', '2024-10-07'],
  ['2025-01-01', '2025-01-01'],
  ['2025-01-28', '2025-02-04'],
  ['2025-04-04', '2025-04-06'],
  ['2025-05-01', '2025-05-05'],
  ['2025-05-31', '2025-06-02'],
  ['2025-10-01', '2025-10-08'],
  ['2026-01-01', '2026-01-03'],
  ['2026-02-15', '2026-02-23'],
  ['2026-04-04', '2026-04-06'],
  ['2026-05-01', '2026-05-05'],
  ['2026-06-19', '2026-06-21'],
  ['2026-09-25', '2026-09-27'],
  ['2026-10-01', '2026-10-07'],
  ['2027-01-01', '2027-01-03'],
  ['2027-02-05', '2027-02-13'],
  ['2027-04-03', '2027-04-05'],
  ['2027-05-01', '2027-05-05'],
  ['2027-06-09', '2027-06-09'],
  ['2027-09-15', '2027-09-15'],
  ['2027-10-01', '2027-10-07'],
] as const

function closedByPublishedCalendar(key: string): boolean {
  return CLOSED_RANGES.some(([from, to]) => key >= from && key <= to)
}

export function isChinaFundTradingDay(date: Date): boolean {
  const key = dateKeyAt(date)
  const day = new Date(`${key}T00:00:00Z`).getUTCDay()
  if (day === 0 || day === 6) return false
  return !closedByPublishedCalendar(key)
}

export function chinaFundCalendarCoverage(date: Date): 'PUBLISHED' | 'WEEKEND_ONLY' {
  const year = Number(dateKeyAt(date).slice(0, 4))
  return year >= CHINA_TRADING_CALENDAR_MIN_YEAR && year <= CHINA_TRADING_CALENDAR_MAX_YEAR
    ? 'PUBLISHED'
    : 'WEEKEND_ONLY'
}

export interface ChinaTradingCalendarHealth {
  minYear: number
  maxYear: number
  status: 'healthy' | 'expiring_soon' | 'expired'
  daysRemaining: number
}

const DAY_MS = 86_400_000

/** 评估内置中国基金交易日历的覆盖时效（按北京日期计算，年底前 30 天内提示即将过期）。 */
export function chinaTradingCalendarHealth(now = new Date()): ChinaTradingCalendarHealth {
  const todayKey = dateKeyAt(now)
  const todayUtc = new Date(`${todayKey}T00:00:00Z`).getTime()
  const maxEndUtc = new Date(`${CHINA_TRADING_CALENDAR_MAX_YEAR}-12-31T00:00:00Z`).getTime()
  const daysRemaining = Math.floor((maxEndUtc - todayUtc) / DAY_MS)
  const status = daysRemaining < 0 ? 'expired' : daysRemaining <= 30 ? 'expiring_soon' : 'healthy'
  return {
    minYear: CHINA_TRADING_CALENDAR_MIN_YEAR,
    maxYear: CHINA_TRADING_CALENDAR_MAX_YEAR,
    status,
    daysRemaining,
  }
}
