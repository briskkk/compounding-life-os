export const HISTORY_RANGE_OPTIONS = [
  { value: 'THIS_WEEK', label: '本周' },
  { value: 'THIS_MONTH', label: '本月' },
  { value: 'THIS_YEAR', label: '今年' },
  { value: 'ALL', label: '全部' },
] as const

export const DEFAULT_HISTORY_RANGE = 'THIS_YEAR'

export function historyPresetOf(value: string | undefined | null) {
  if (value === 'LAST_7_DAYS') return 'THIS_WEEK'
  if (value === 'LAST_30_DAYS') return 'THIS_MONTH'
  if (value === 'LAST_YEAR') return 'THIS_YEAR'
  return HISTORY_RANGE_OPTIONS.find((item) => item.value === value)?.value
}

import type { ThermometerDisciplineRules } from '@/lib/engine/market-thermometer'
import type { QdiiPremiumConfig } from '@/lib/engine/qdii-premium'

// 用户偏好：存于 User.preferences（JSON 字符串），结构与解析
export interface UserPreferences {
  /** 资产页历史收益默认区间（PerformancePreset 键） */
  defaultRange?: string
  /** 市场温度计自定义纪律规则（阈值、定投倍数与目标权益仓位） */
  thermometerRules?: ThermometerDisciplineRules
  /** 海外宽基 QDII 溢价监控配置（纪律门槛、自选代码、场外限额清单） */
  qdiiPremium?: QdiiPremiumConfig
}

export const DEFAULT_RANGE_VALUES = [
  'THIS_WEEK', 'THIS_MONTH', 'THIS_YEAR', 'LAST_7_DAYS',
  'LAST_30_DAYS', 'LAST_YEAR', 'ALL',
] as const

export function parsePreferences(raw: string | null): UserPreferences {
  try {
    const parsed = raw ? (JSON.parse(raw) as UserPreferences) : {}
    return typeof parsed === 'object' && parsed != null ? parsed : {}
  } catch {
    return {}
  }
}
