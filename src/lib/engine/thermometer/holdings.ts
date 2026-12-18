// 市场温度计：持仓市场归属分类、原币价格解析与组合温度计算
import type { DailyClosePoint } from '@/lib/market/thermometer-data'
import {
  DEFAULT_DISCIPLINE_RULES,
  normalizeDisciplineRules,
  resolveDisciplineTier,
  temperatureZoneOf,
  type DisciplineTier,
  type MarketBucketKey,
  type TemperatureZone,
  type ThermometerDisciplineRules,
  type ThermometerHolding,
  type ThermometerPricePoint,
} from './discipline'

export interface AssetTemperature {
  assetId: string
  name: string
  symbol: string
  valueCny: number
  weight: number
  temperature: number // 0..100
  zone: TemperatureZone
  zoneLabel: string
  percentile250: number // 0..1
  maDeviation: number | null
  sampleDays: number
  unrealizedCny: number
  unrealizedPct: number | null
  marketBucket: MarketBucketKey
  actionLabel: string
}

export interface PortfolioThermometerResult {
  weightedTemperature: number | null
  zone: TemperatureZone | null
  zoneLabel: string
  coverageWeight: number
  items: AssetTemperature[]
  missingCount: number
}

export function classifyHoldingMarketBucket(holding: {
  name: string
  symbol: string
  cls: string
  currency?: string
}): MarketBucketKey {
  const cls = holding.cls.toUpperCase()
  const name = holding.name.toUpperCase()
  const sym = holding.symbol.toUpperCase()

  if (cls === 'CASH' || /货币|余额宝|朝朝宝|零钱通|现金/.test(holding.name)) return 'CASH'
  if (cls === 'GOLD' || sym === 'AU9999' || /黄金|金条|积存金|518880|518800|159934/.test(holding.name + sym)) return 'GOLD'

  // 港股 / 恒生 / 中概
  if (
    holding.currency === 'HKD' ||
    /\.HK$|^\d{5}$/.test(sym) ||
    /恒生|恒科|港股|中概|香港|HSI|HSTECH/.test(name)
  ) {
    return 'HK_EQUITY'
  }

  // 美股 / 纳斯达克 / 标普 / 费半 / QDII 美股基金
  if (
    holding.currency === 'USD' ||
    /^[A-Z]{1,5}(\.[A-Z])?$/.test(sym) ||
    /纳斯达克|纳指|标普|美股|费城|半导体.*美|道琼斯|道指|QQQ|NDX|SPX|SP500|SOX|US/.test(name)
  ) {
    return 'US_TECH'
  }

  return 'CN_EQUITY'
}

export function resolveThermometerNativePrice(params: {
  quotePrice?: number | null
  valuedPriceCny?: number | null
  priceSource?: string | null
  currencyRate?: number | null
}): number | null {
  if (params.quotePrice != null && Number.isFinite(params.quotePrice) && params.quotePrice > 0) {
    return params.quotePrice
  }
  if (
    params.priceSource === 'MARKET'
    && params.valuedPriceCny != null
    && Number.isFinite(params.valuedPriceCny)
    && params.valuedPriceCny > 0
  ) {
    const rate = params.currencyRate != null && Number.isFinite(params.currencyRate) && params.currencyRate > 0
      ? params.currencyRate
      : 1
    return params.valuedPriceCny / rate
  }
  return null
}

export function computeSeriesTrendTemperature(
  points: DailyClosePoint[],
  latestPrice?: number | null,
  options?: { windowDays?: number },
): {
  temperature: number
  percentile250: number
  maDeviation: number | null
  ma200Deviation: number | null
  drawdownFrom1yHigh: number | null
  sampleDays: number
} | null {
  const valid = points.filter((p) => Number.isFinite(p.close) && p.close > 0)
  if (valid.length < 20) return null
  const windowDays = options?.windowDays != null && options.windowDays >= 20 ? options.windowDays : 250
  const windowSlice = valid.slice(-windowDays)
  const latest = latestPrice != null && latestPrice > 0 ? latestPrice : windowSlice[windowSlice.length - 1].close
  const closes = windowSlice.map((p) => p.close)
  const min = Math.min(...closes, latest)
  const max = Math.max(...closes, latest)
  const percentile250 = max > min ? (latest - min) / (max - min) : 0.5

  const maWindow = closes.slice(-Math.min(120, closes.length))
  const ma = maWindow.reduce((s, c) => s + c, 0) / maWindow.length
  const maDeviation = ma > 0 ? (latest - ma) / ma : null
  const devScore =
    maDeviation != null
      ? Math.min(1, Math.max(0, (maDeviation + 0.25) / 0.5))
      : percentile250

  let ma200Deviation: number | null = null
  if (valid.length >= 200) {
    const slice200 = valid.slice(-200)
    const ma200 = slice200.reduce((s, p) => s + p.close, 0) / slice200.length
    if (ma200 > 0) ma200Deviation = (latest - ma200) / ma200
  }

  const recent250 = valid.slice(-250).map((p) => p.close)
  const max1y = Math.max(...recent250, latest)
  const drawdownFrom1yHigh = max1y > 0 ? (latest - max1y) / max1y : null

  const temperature = Math.round(Math.min(100, Math.max(0, (percentile250 * 0.7 + devScore * 0.3) * 100)) * 10) / 10
  return { temperature, percentile250, maDeviation, ma200Deviation, drawdownFrom1yHigh, sampleDays: windowSlice.length }
}

export function computePortfolioThermometer(
  holdings: ThermometerHolding[],
  priceSeriesBySymbol: Map<string, ThermometerPricePoint[]>,
  rules: ThermometerDisciplineRules = DEFAULT_DISCIPLINE_RULES,
): PortfolioThermometerResult {
  const candidates = holdings.filter(
    (h) => h.valueCny > 0 && h.cls !== 'CASH' && h.cls !== 'REAL_ESTATE',
  )
  const totalValue = candidates.reduce((s, h) => s + h.valueCny, 0)
  if (totalValue <= 0) {
    return {
      weightedTemperature: null,
      zone: null,
      zoneLabel: '暂无样本',
      coverageWeight: 0,
      items: [],
      missingCount: 0,
    }
  }

  const items: AssetTemperature[] = []
  let missingCount = 0
  let coveredValue = 0
  let weightedSum = 0

  for (const h of candidates) {
    const raw = priceSeriesBySymbol.get(h.symbol) ?? []
    const marketBucket = classifyHoldingMarketBucket(h)
    const trend = computeSeriesTrendTemperature(raw, h.currentPrice, {
      windowDays: marketBucket === 'GOLD' ? 750 : 250,
    })
    if (!trend) {
      missingCount += 1
      continue
    }
    const tier = resolveDisciplineTier(trend.temperature, rules)
    const actionLabel =
      tier.zone === 'FREEZING'
        ? `极冷 · ${tier.dcaMultiplier}x 加仓区`
        : tier.zone === 'COOL'
          ? `偏冷 · ${tier.dcaMultiplier}x 低吸区`
          : tier.zone === 'NEUTRAL'
            ? `常温 · ${tier.dcaMultiplier}x 持有`
            : tier.zone === 'WARM'
              ? `偏热 · 缩减买入`
              : '过热 · 分批止盈'

    coveredValue += h.valueCny
    weightedSum += trend.temperature * h.valueCny
    items.push({
      assetId: h.assetId,
      name: h.name,
      symbol: h.symbol,
      valueCny: h.valueCny,
      weight: h.valueCny / totalValue,
      temperature: trend.temperature,
      zone: tier.zone,
      zoneLabel: tier.label,
      percentile250: trend.percentile250,
      maDeviation: trend.maDeviation,
      sampleDays: trend.sampleDays,
      unrealizedCny: h.unrealizedCny ?? 0,
      unrealizedPct: h.unrealizedPct ?? null,
      marketBucket,
      actionLabel,
    })
  }

  items.sort((a, b) => b.weight - a.weight)
  const weightedTemperature = coveredValue > 0 ? Math.round((weightedSum / coveredValue) * 10) / 10 : null
  const z = weightedTemperature != null ? temperatureZoneOf(weightedTemperature, rules) : null

  return {
    weightedTemperature,
    zone: z?.zone ?? null,
    zoneLabel: z?.label ?? '样本不足',
    coverageWeight: totalValue > 0 ? coveredValue / totalValue : 0,
    items,
    missingCount,
  }
}

// ── 2. 波动率恐慌指标评估（VXN / VIX / GVZ） ──────────────────────────────────
