'use server'

import { getSession } from './session'
import { fundNavDayRange } from './market/fund-nav'
import { loadTradingDayTransactions } from './services/trading-day-transactions'

export interface CalendarDayTransaction {
  id: string
  assetClass: string
  type: string
  assetName: string
  amount: number
  currency: string
  internal: boolean
}

export type CalendarDayTransactionsResult =
  | { ok: true; txs: CalendarDayTransaction[] }
  | { ok: false; error: string }

/** 收益日历与回放共用交易日归属，真实成交时刻用于排序。 */
export async function getCalendarDayTransactions(dateKey: string, assetIds?: string[]): Promise<CalendarDayTransactionsResult> {
  if (!fundNavDayRange(dateKey)) return { ok: false, error: '日期格式不正确' }
  const ctx = await getSession()
  if (!ctx) return { ok: false, error: '尚未初始化家庭空间' }
  if (assetIds !== undefined && (!Array.isArray(assetIds) || assetIds.some((id) => typeof id !== 'string')))
    return { ok: false, error: '资产筛选不正确' }

  const byDay = await loadTradingDayTransactions(ctx, dateKey, dateKey, new Date(), assetIds)
  return { ok: true, txs: byDay.get(dateKey) ?? [] }
}
