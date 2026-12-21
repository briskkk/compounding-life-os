import type { DailyTradeActivity } from './daily-trades'
import type { PriceSource } from './types'
import { summarizeStrategyDay, type GroupDayReturn, type StrategyDayStatus } from './strategy-groups'

export interface WatchHolding {
  assetId: string
  symbol: string
  quoteSymbol: string
  strategyGroup?: string
  name: string
  cls: string
  currency: string
  qty: number
  dailyActivity?: DailyTradeActivity
  reportQty: number
  reportPrice: number | null
  reportPrevious: number | null
  reportRate: number
  reportPnl: number | null
  reportPnlBasis: number | null
  reportQuoteStatus: StrategyDayStatus
  rateToCny: number
  prevClose: number | null
  price: number | null
  tradingDate: string | null
  source: string | null
  fallbackValueCny: number
  priceSource: PriceSource
  /** 基金模型估值的置信度（%）；低置信时来源列弱化标注。 */
  confidencePct?: number | null
  /** 所选交易日存在成交净值日已到、尚未确认份额的基金申购（行内提示）。 */
  hasPendingPurchase?: boolean
  /** 所选交易日已跨过成交净值日（navDate < reportDay）、影响当日收益覆盖的待确认申购。 */
  hasPendingReturnGap?: boolean
}

export interface StaticRow {
  assetId: string | null
  symbol: string
  name: string
  valueCny: number
  note: string
  priceSource: PriceSource
  sourceLabel?: string
  strategyGroup?: string
  strategyStatus?: 'cash' | 'manual'
  reportPnl?: number | null
}

export function watchHoldingValue(holding: WatchHolding, price: number | null = holding.price) {
  return price == null ? holding.fallbackValueCny : holding.qty * price * holding.rateToCny
}

export function hasWatchDayPnl(holding: WatchHolding, historical = false) {
  if (historical) return holding.reportPnl != null
  return holding.reportPrice != null
    && (Math.abs(holding.reportQty) > 1e-9 || holding.dailyActivity != null || holding.reportPnl != null)
}

export function summarizeWatchGroups(
  holdings: (WatchHolding & { valueCny?: number })[],
  staticRows: StaticRow[],
  portfolioPnl: number | null,
  groupReturns?: GroupDayReturn[],
  historical = false,
) {
  return summarizeStrategyDay([
    ...holdings.map((row) => {
      const pnl = hasWatchDayPnl(row, historical) ? row.reportPnl : null
      const basis = row.reportPnlBasis
      const status: StrategyDayStatus = pnl != null || row.reportQuoteStatus === 'market-closed' || row.reportQuoteStatus === 'suspended' ? row.reportQuoteStatus
        : row.reportQty === 0 && !row.dailyActivity ? 'next-session' : row.cls === 'FUND' ? 'waiting-nav' : 'missing'
      return {
        group: row.strategyGroup,
        baseline: basis,
        holding: {
          id: row.assetId, name: row.name, symbol: row.symbol,
          value: Math.max(0, row.valueCny ?? watchHoldingValue(row)),
          pnl, pct: pnl != null && basis != null && basis > 0 ? pnl / basis : null,
          status, closed: Math.abs(row.qty) <= 1e-9,
          ...(row.hasPendingPurchase ? { pendingPurchase: true } : {}),
          ...(row.hasPendingReturnGap ? { pendingReturnGap: true } : {}),
        },
      }
    }),
    ...staticRows.flatMap((row) => row.assetId && row.strategyStatus ? [{
      group: row.strategyGroup,
      baseline: row.strategyStatus === 'cash' ? row.valueCny : null,
      holding: {
        id: row.assetId, name: row.name, symbol: row.symbol, value: Math.max(0, row.valueCny),
        pnl: row.reportPnl ?? null, pct: null, status: row.strategyStatus, closed: false,
      },
    }] : []),
  ], portfolioPnl, groupReturns)
}
