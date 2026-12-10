import { prisma } from '@/lib/db'
import { Empty } from '@/components/ui/ui'
import { CandleChart, PriceLineChart, type TradeMarker } from '@/components/ui/charts'
import { MarketSourceTag } from '@/components/ui/valuation-source'
import { historySmart } from '@/lib/market'
import { persistBars } from '@/lib/market/persist'
import { dailyCloses, PROVIDER_LABEL } from '@/lib/market/simulated'
import { parseSymbol } from '@/lib/market/symbols'
import { dateKeyAt } from '@/lib/engine/watch-market'
import { tradingDayOf } from '@/lib/engine/trading-day'
import type { AssetClass, TxType } from '@/lib/engine/types'
import { C } from '@/lib/colors'

export interface AssetChartTxInput {
  type: TxType
  voidedAt: Date | null
  price: number | null
  quantity: number | null
  amount: number
  occurredAt: Date
  navDate: Date | null
  note: string | null
}

export async function AssetPriceChartSection({
  asset,
  historySymbol,
  isMarket,
  isLongTermAsset,
  earliestTxMs,
  txs,
}: {
  asset: { id: string; symbol: string; cls: AssetClass; currency: string; manual: boolean }
  historySymbol: string
  isMarket: boolean
  isLongTermAsset: boolean
  earliestTxMs: number | null
  txs: AssetChartTxInput[]
}) {
  let chartData: { date: string; close: number }[] = []
  let ohlcData: { date: string; open: number; close: number; high: number; low: number }[] = []
  let chartSource: string | null = null

  if (isMarket) {
    const from = new Date(Math.min(
      Date.now() - 800 * 86400000,
      earliestTxMs != null ? earliestTxMs - 86400000 : Number.POSITIVE_INFINITY,
    ))
    const to = new Date()
    if (parseSymbol(historySymbol).market !== 'OTHER') {
      const live = await historySmart(historySymbol, from, to, { route: asset.cls === 'FUND' ? 'FUND' : 'EXCHANGE' })
      if (live.source !== PROVIDER_LABEL && live.bars.length > 0) {
        chartSource = live.source
        const visibleBars = live.bars.slice(-180)
        const hasOhlc = visibleBars.every((b) => b.open != null && b.high != null && b.low != null)
        if (hasOhlc) {
          ohlcData = visibleBars.map((b) => ({
            date: dateKeyAt(b.date),
            open: b.open!,
            close: b.close,
            high: b.high!,
            low: b.low!,
          }))
        } else {
          chartData = visibleBars.map((b) => ({ date: dateKeyAt(b.date), close: Math.round(b.close * 10000) / 10000 }))
        }
        await persistBars(prisma, historySymbol, live.bars, live.source)
      } else {
        const stored = await prisma.priceBar.findMany({
          where: { symbol: historySymbol, source: { not: PROVIDER_LABEL }, date: { gte: from } },
          orderBy: { date: 'asc' },
        })
        if (stored.length > 0) {
          chartSource = stored[0].source
          chartData = stored.slice(-180).map((b) => ({ date: dateKeyAt(b.date), close: Math.round(Number(b.close) * 10000) / 10000 }))
        }
      }
    } else {
      chartSource = PROVIDER_LABEL
      const simulatedBars = dailyCloses(asset.symbol, from, to)
      chartData = simulatedBars.slice(-180).map((b) => ({
        date: dateKeyAt(b.date),
        close: Math.round(b.close * 10000) / 10000,
      }))
    }
  }

  const chartDates = new Set((ohlcData.length > 0 ? ohlcData : chartData).map((d) => d.date))
  const tradeMarkers: TradeMarker[] = (() => {
    const byDate = new Map<string, TradeMarker>()
    for (const t of txs) {
      if (t.type !== 'BUY' && t.type !== 'SELL') continue
      if (t.voidedAt || t.price == null) continue
      const date = tradingDayOf(t, asset)
      if (!chartDates.has(date)) continue
      if (!byDate.has(date)) {
        byDate.set(date, {
          date,
          price: t.price,
          type: t.type as 'BUY' | 'SELL',
          qty: t.quantity ?? 0,
          amount: t.amount,
          note: t.note ?? undefined,
        })
      }
    }
    return [...byDate.values()]
  })()

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 text-[12px] text-ink-faint">
        {chartSource && (
          <span className="flex items-center gap-2">
            <MarketSourceTag source={chartSource} showProvider />
            {ohlcData.length || chartData.length} 个交易日 · {asset.currency}
          </span>
        )}
      </div>
      {ohlcData.length > 0 ? (
        <CandleChart data={ohlcData} markers={tradeMarkers} />
      ) : chartData.length > 0 ? (
        <PriceLineChart data={chartData} color={C.info} markers={tradeMarkers} />
      ) : (
        <div className="flex min-h-32 items-center border-y border-line">
          <Empty>
            {asset.cls === 'CASH'
              ? '现金资产无价格走势'
              : asset.manual || asset.cls === 'REAL_ESTATE'
                ? isLongTermAsset
                  ? '长期资产不接入行情，可在本页更新购股、分红和估值记录'
                  : '手动估值资产无行情序列，可在流水页录入估值'
                : '暂无真实历史行情，可等待自动刷新或在数据健康页补齐'}
          </Empty>
        </div>
      )}
      {tradeMarkers.length > 0 && (
        <div className="mt-2.5 flex flex-wrap items-center justify-center gap-x-5 gap-y-1 text-[12px] text-ink-faint">
          <span className="flex items-center gap-1.5">
            <i className="inline-block h-2 w-2 rounded-full" style={{ background: C.up }} />
            买入
          </span>
          <span className="flex items-center gap-1.5">
            <i className="inline-block h-2 w-2 rounded-full" style={{ background: C.down }} />
            卖出
          </span>
          <span>悬停圆点查看交易详情</span>
        </div>
      )}
    </div>
  )
}
