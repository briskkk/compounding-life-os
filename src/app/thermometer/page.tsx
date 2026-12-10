// 独立「市场温度计」投前决策工作台：
// 聚合全球市场恐慌指标（VXN / VIX / CNN / GVZ）、主流宽基估值红绿灯、
// 与当前家庭真实持仓、可用现金弹药和近 1 年买卖流水。
import { getSession } from '@/lib/session'
import { prisma } from '@/lib/db'
import { scopedDb } from '@/lib/scoped'
import { loadEngineState } from '@/lib/queries'
import { mergePositionsByAsset } from '@/lib/engine/merge'
import { isInvestableAsset } from '@/lib/asset-classification'
import { aliasGoldPrices, priceLookupSymbols } from '@/lib/market/gold'
import { parsePreferences } from '@/lib/preferences'
import { loadGlobalMarketThermometer } from '@/lib/market/thermometer-data'
import {
  normalizeDisciplineRules,
  resolveThermometerNativePrice,
  type ThermometerHolding,
  type ThermometerPricePoint,
  type TradeMarkerInput,
} from '@/lib/engine/market-thermometer'
import { SetupScreen } from '@/components/ui/ui'
import { ThermometerWorkspace } from '@/components/watch/thermometer-workspace'
import './thermometer.css'

export const dynamic = 'force-dynamic'

export default async function ThermometerPage() {
  const ctx = await getSession()
  if (!ctx) return <SetupScreen />
  const db = scopedDb(prisma, ctx)

  const oneYearAgo = new Date(Date.now() - 375 * 86_400_000)

  const [state, globalRaw, userRow, recentTxs] = await Promise.all([
    loadEngineState(ctx),
    loadGlobalMarketThermometer(),
    ctx.userId
      ? prisma.user.findUnique({ where: { id: ctx.userId }, select: { preferences: true } })
      : Promise.resolve(null),
    db.transaction.findMany({
      where: {
        voidedAt: null,
        internal: false,
        type: { in: ['BUY', 'SELL'] },
        occurredAt: { gte: oneYearAgo },
      },
      include: { asset: { select: { name: true, currency: true } } },
      orderBy: { occurredAt: 'asc' },
    }),
  ])

  const mergedInvestable = mergePositionsByAsset(state.valued).filter(
    (p) => p.value > 0 && isInvestableAsset(p.asset),
  )

  const nonCashAssets = mergedInvestable
    .filter((p) => p.asset.cls !== 'CASH')
    .map((p) => p.asset)
  const lookupSymbols = priceLookupSymbols(nonCashAssets)

  const priceBars = lookupSymbols.length > 0
    ? await prisma.priceBar.findMany({
        where: { symbol: { in: lookupSymbols } },
        select: { symbol: true, date: true, close: true },
        orderBy: { date: 'asc' },
      })
    : []

  const priceBySymbol = new Map<string, ThermometerPricePoint[]>()
  for (const bar of priceBars) {
    const list = priceBySymbol.get(bar.symbol) ?? []
    list.push({ date: bar.date.toISOString().slice(0, 10), close: Number(bar.close) })
    priceBySymbol.set(bar.symbol, list)
  }
  aliasGoldPrices(priceBySymbol, nonCashAssets)

  const holdings: ThermometerHolding[] = mergedInvestable.map((p) => {
    const rate = state.currencyRates[p.asset.currency as keyof typeof state.currencyRates] ?? 1
    const quote = state.quotes.get(p.asset.symbol)
    return {
      assetId: p.assetId,
      name: p.asset.name,
      symbol: p.asset.symbol,
      cls: p.asset.cls,
      currency: p.asset.currency,
      valueCny: p.value,
      costCny: p.costCny,
      unrealizedCny: p.unrealized,
      unrealizedPct: p.unrealizedPct,
      currentPrice: resolveThermometerNativePrice({
        quotePrice: quote?.price,
        valuedPriceCny: p.price,
        priceSource: p.priceSource,
        currencyRate: rate,
      }),
    }
  })

  const trades: TradeMarkerInput[] = recentTxs.map((tx) => {
    const rate = state.currencyRates[tx.asset.currency as keyof typeof state.currencyRates] ?? 1
    return {
      date: tx.occurredAt.toISOString().slice(0, 10),
      type: tx.type as 'BUY' | 'SELL',
      amountCny: Number(tx.amount) * rate,
      assetName: tx.asset.name,
    }
  })

  const prefs = parsePreferences(userRow?.preferences ?? null)
  const initialRules = normalizeDisciplineRules(prefs.thermometerRules)

  return (
    <div className="page-shell">
      <ThermometerWorkspace
        initialRaw={globalRaw}
        holdings={holdings}
        priceSeriesEntries={[...priceBySymbol.entries()]}
        trades={trades}
        initialRules={initialRules}
        canWrite={ctx.role !== 'VIEWER'}
      />
    </div>
  )
}
