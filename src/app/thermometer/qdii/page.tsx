// 海外宽基 QDII ETF 溢价监控工作台（市场温度计二级子页）
// 聚合纳斯达克 100 / 标普 500 场内 ETF 双口径溢价、美股期指、个人持仓换仓价差、
// 近 1 年历史溢价分位及「场内溢价 vs 场外限额」建仓试算。
import { getSession } from '@/lib/session'
import { prisma } from '@/lib/db'
import { loadEngineState } from '@/lib/queries'
import { mergePositionsByAsset } from '@/lib/engine/merge'
import { isInvestableAsset } from '@/lib/asset-classification'
import { parsePreferences } from '@/lib/preferences'
import { normalizeQdiiConfig, type QdiiHoldingInput } from '@/lib/engine/qdii-premium'
import { loadQdiiPremiumSnapshot } from '@/lib/market/qdii-premium-data'
import { loadGlobalMarketThermometer } from '@/lib/market/thermometer-data'
import {
  buildBroadIndexRows,
  buildMarketExposureMatrix,
  evaluateVolatilityGauge,
  normalizeDisciplineRules,
} from '@/lib/engine/market-thermometer'
import { SetupScreen } from '@/components/ui/ui'
import { QdiiPremiumWorkspace } from '@/components/watch/qdii-premium-workspace'
import './qdii-premium.css'

export const dynamic = 'force-dynamic'

export default async function QdiiPremiumPage() {
  const ctx = await getSession()
  if (!ctx) return <SetupScreen />

  const userRow = ctx.userId
    ? await prisma.user.findUnique({ where: { id: ctx.userId }, select: { preferences: true } })
    : null
  const prefs = parsePreferences(userRow?.preferences ?? null)
  const initialConfig = normalizeQdiiConfig(prefs.qdiiPremium)
  const thermoRules = normalizeDisciplineRules(prefs.thermometerRules)

  const [state, qdiiRaw, thermoRaw] = await Promise.all([
    loadEngineState(ctx),
    loadQdiiPremiumSnapshot({ customWatchlist: initialConfig.customWatchlist }),
    loadGlobalMarketThermometer().catch(() => null),
  ])

  const mergedInvestable = mergePositionsByAsset(state.valued).filter(
    (p) => p.value > 0 && isInvestableAsset(p.asset),
  )

  const holdings: QdiiHoldingInput[] = mergedInvestable.map((p) => ({
    assetId: p.assetId,
    symbol: p.asset.symbol,
    name: p.asset.name,
    cls: p.asset.cls,
    currency: p.asset.currency,
    valueCny: p.value,
    quantity: p.quantity,
    costCny: p.costCny,
    unrealizedPct: p.unrealizedPct,
  }))

  let usMarketTemperature: number | null = null
  if (thermoRaw) {
    const vxn = evaluateVolatilityGauge('vxn', thermoRaw.gauges.vxn)
    const vix = evaluateVolatilityGauge('vix', thermoRaw.gauges.vix)
    const gvz = evaluateVolatilityGauge('gvz', thermoRaw.gauges.gvz)
    const thermoHoldings = mergedInvestable.map((p) => ({
      assetId: p.assetId,
      name: p.asset.name,
      symbol: p.asset.symbol,
      cls: p.asset.cls,
      currency: p.asset.currency,
      valueCny: p.value,
      costCny: p.costCny,
      unrealizedCny: p.unrealized,
      unrealizedPct: p.unrealizedPct,
      currentPrice: p.price,
    }))
    const broad = buildBroadIndexRows(thermoRaw, thermoHoldings, thermoRules)
    const matrix = buildMarketExposureMatrix(thermoHoldings, broad, { vxn, vix, gvz }, thermoRaw.cnn.score, thermoRules)
    usMarketTemperature = matrix.rows.find((r) => r.bucket === 'US_TECH')?.marketTemperature ?? null
  }

  return (
    <div className="page-shell">
      <QdiiPremiumWorkspace
        initialRaw={qdiiRaw}
        holdings={holdings}
        initialConfig={initialConfig}
        usMarketTemperature={usMarketTemperature}
        canWrite={ctx.role !== 'VIEWER'}
      />
    </div>
  )
}
