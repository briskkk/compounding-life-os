import { isChinaFundTradingDay } from './china-trading-calendar'
import { dateKeyAt } from './watch-market'

const DAY = 86_400_000

/** Au99.99 夜市是下一场交易的开端。长假前夜市暂停，普通周五夜市属于周一。 */
export function sgeSessionDate(at: Date): string | null {
  const day = dateKeyAt(at)
  const stamp = Date.parse(`${day}T00:00:00Z`)
  const elapsed = at.getTime() - Date.parse(`${day}T00:00:00+08:00`)
  const minute = Math.floor(elapsed / 60_000)
  const nightStart = minute >= 20 * 60 ? stamp : minute <= 150 ? stamp - DAY : null
  if (nightStart == null) return isChinaFundTradingDay(new Date(stamp)) ? day : null
  const night = new Date(nightStart)
  if (!isChinaFundTradingDay(night)) return null
  const next = new Date(nightStart + (night.getUTCDay() === 5 ? 3 : 1) * DAY)
  return isChinaFundTradingDay(next) ? dateKeyAt(next) : null
}
