/**
 * 市场温度计与投前决策引擎（纯函数）：
 * 1. 全球恐慌与情绪评分：VXN（纳指100恐慌）、VIX（标普500恐慌）、GVZ（黄金波动率）、CNN 恐贪指数。
 * 2. 宽基指数估值与趋势红绿灯：PE/PB 历史百分位 + 250 日价格分位 + 120 日均线偏离。
 * 3. 个人持仓 × 市场情绪对照矩阵：自动识别美股/QDII纳指、A股、港股、黄金与现金弹药。
 * 4. 可自定义「温度 → 定投倍数 / 权益仓位」纪律规则与现金弹药分配试算器。
 * 5. 1 年情绪走势与真实买卖流水打点对齐。
 */

import type {
  DailyClosePoint,
  GlobalMarketThermometerRaw,
  IndexValuationItem,
  MarketDailySnapshot,
} from '@/lib/market/thermometer-data'

export interface ThermometerHolding {
  assetId: string
  name: string
  symbol: string
  cls: string
  currency?: string
  valueCny: number
  costCny?: number
  unrealizedCny?: number
  unrealizedPct?: number | null
  currentPrice: number | null
  strategyGroup?: string | null
}

export interface ThermometerPricePoint {
  date: string
  close: number
}

export type TemperatureZone = 'FREEZING' | 'COOL' | 'NEUTRAL' | 'WARM' | 'OVERHEATED'

export type SentimentLevel = 'EXTREME_FEAR' | 'FEAR' | 'NEUTRAL' | 'GREED' | 'EXTREME_GREED'

export type MarketBucketKey = 'US_TECH' | 'CN_EQUITY' | 'HK_EQUITY' | 'GOLD' | 'CASH'

export type TrafficLight = 'GREEN' | 'YELLOW' | 'RED' | 'UNKNOWN'

export interface DisciplineTier {
  zone: TemperatureZone
  label: string
  dcaMultiplier: number
  equityTargetPct: number // 0..100
  guidance: string
}

export interface ThermometerDisciplineRules {
  /** 极度恐慌 / 冰点上限（默认 20） */
  extremeFearMax: number
  /** 恐慌偏冷上限（默认 35） */
  fearMax: number
  /** 常态区间上限（默认 65） */
  neutralMax: number
  /** 偏热贪婪上限（默认 80） */
  greedMax: number
  /** 五档定投倍数 [极度恐慌, 恐慌偏冷, 常态, 偏热, 过热] */
  dcaMultipliers: [number, number, number, number, number]
  /** 五档建议权益仓位上限 % */
  equityTargets: [number, number, number, number, number]
}

export const DEFAULT_DISCIPLINE_RULES: ThermometerDisciplineRules = {
  extremeFearMax: 20,
  fearMax: 35,
  neutralMax: 65,
  greedMax: 80,
  dcaMultipliers: [2.0, 1.5, 1.0, 0.5, 0],
  equityTargets: [85, 75, 60, 45, 30],
}

export function normalizeDisciplineRules(input?: Partial<ThermometerDisciplineRules> | null): ThermometerDisciplineRules {
  if (!input || typeof input !== 'object') return DEFAULT_DISCIPLINE_RULES
  const clamp = (v: unknown, min: number, max: number, fallback: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback

  const extremeFearMax = clamp(input.extremeFearMax, 5, 30, DEFAULT_DISCIPLINE_RULES.extremeFearMax)
  const fearMax = clamp(input.fearMax, extremeFearMax + 5, 48, DEFAULT_DISCIPLINE_RULES.fearMax)
  const neutralMax = clamp(input.neutralMax, fearMax + 10, 75, DEFAULT_DISCIPLINE_RULES.neutralMax)
  const greedMax = clamp(input.greedMax, neutralMax + 5, 95, DEFAULT_DISCIPLINE_RULES.greedMax)

  const rawMult = Array.isArray(input.dcaMultipliers) && input.dcaMultipliers.length === 5
    ? input.dcaMultipliers
    : DEFAULT_DISCIPLINE_RULES.dcaMultipliers
  const dcaMultipliers: [number, number, number, number, number] = [
    clamp(rawMult[0], 0, 5, DEFAULT_DISCIPLINE_RULES.dcaMultipliers[0]),
    clamp(rawMult[1], 0, 5, DEFAULT_DISCIPLINE_RULES.dcaMultipliers[1]),
    clamp(rawMult[2], 0, 5, DEFAULT_DISCIPLINE_RULES.dcaMultipliers[2]),
    clamp(rawMult[3], 0, 5, DEFAULT_DISCIPLINE_RULES.dcaMultipliers[3]),
    clamp(rawMult[4], 0, 5, DEFAULT_DISCIPLINE_RULES.dcaMultipliers[4]),
  ]

  const rawEq = Array.isArray(input.equityTargets) && input.equityTargets.length === 5
    ? input.equityTargets
    : DEFAULT_DISCIPLINE_RULES.equityTargets
  const equityTargets: [number, number, number, number, number] = [
    clamp(rawEq[0], 10, 100, DEFAULT_DISCIPLINE_RULES.equityTargets[0]),
    clamp(rawEq[1], 10, 100, DEFAULT_DISCIPLINE_RULES.equityTargets[1]),
    clamp(rawEq[2], 10, 100, DEFAULT_DISCIPLINE_RULES.equityTargets[2]),
    clamp(rawEq[3], 10, 100, DEFAULT_DISCIPLINE_RULES.equityTargets[3]),
    clamp(rawEq[4], 0, 100, DEFAULT_DISCIPLINE_RULES.equityTargets[4]),
  ]

  return { extremeFearMax, fearMax, neutralMax, greedMax, dcaMultipliers, equityTargets }
}

export function temperatureZoneOf(
  temp: number,
  rules: ThermometerDisciplineRules = DEFAULT_DISCIPLINE_RULES,
): { zone: TemperatureZone; label: string } {
  if (temp < rules.extremeFearMax) return { zone: 'FREEZING', label: '冰点恐慌' }
  if (temp < rules.fearMax) return { zone: 'COOL', label: '偏冷低估' }
  if (temp < rules.neutralMax) return { zone: 'NEUTRAL', label: '常温均衡' }
  if (temp < rules.greedMax) return { zone: 'WARM', label: '偏热谨慎' }
  return { zone: 'OVERHEATED', label: '过热贪婪' }
}

export function resolveDisciplineTier(
  temp: number,
  rules: ThermometerDisciplineRules = DEFAULT_DISCIPLINE_RULES,
): DisciplineTier {
  const { zone, label } = temperatureZoneOf(temp, rules)
  const indexMap: Record<TemperatureZone, number> = {
    FREEZING: 0,
    COOL: 1,
    NEUTRAL: 2,
    WARM: 3,
    OVERHEATED: 4,
  }
  const idx = indexMap[zone]
  const guidances = [
    '极度恐慌区，优先动用现金分批低吸或加倍定投',
    '偏冷低估区，适合逢跌加仓或提高定投系数',
    '常温合理区，维持既定仓位与常态定投',
    '偏热贪婪区，暂停一次性追高，缩减定投',
    '极度过热区，停止买入并分批止盈回笼现金',
  ]
  return {
    zone,
    label,
    dcaMultiplier: rules.dcaMultipliers[idx],
    equityTargetPct: rules.equityTargets[idx],
    guidance: guidances[idx],
  }
}

// ── 1. 单标的与组合持仓温度计（向后兼容原引擎） ─────────────────────────────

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

export interface EvaluatedVolatilityGauge {
  key: 'vxn' | 'vix' | 'gvz'
  symbol: string
  label: string
  latest: number | null
  changePct: number | null
  percentile52w: number | null
  ma50Deviation: number | null
  /** 转换为统一 0–100° 温度（数值越低越恐慌，与温度计方向一致） */
  temperature: number | null
  level: SentimentLevel | null
  levelLabel: string
  thresholdHint: string
  isExtremeFear: boolean
  isExtremeGreed: boolean
  asOf: string | null
  source: string
  error?: string
}

export function evaluateVolatilityGauge(
  key: 'vxn' | 'vix' | 'gvz',
  snap: MarketDailySnapshot,
): EvaluatedVolatilityGauge {
  const specs = {
    vxn: {
      extremeFear: 35,
      fear: 25,
      neutral: 18,
      greed: 14,
      lowRef: 13,
      highRef: 42,
      hint: '≥35 极度恐慌 · 25–35 恐慌 · 18–25 常态 · <18 自满',
    },
    vix: {
      extremeFear: 30,
      fear: 20,
      neutral: 15,
      greed: 12,
      lowRef: 11,
      highRef: 38,
      hint: '≥30 极度恐慌 · 20–30 恐慌 · 15–20 常态 · <15 自满',
    },
    gvz: {
      extremeFear: 24,
      fear: 18,
      neutral: 13,
      greed: 10,
      lowRef: 10,
      highRef: 28,
      hint: '≥24 高波恐慌 · 18–24 偏高 · 13–18 常态 · <13 平静',
    },
  }[key]

  if (snap.latest == null) {
    return {
      key,
      symbol: snap.symbol,
      label: snap.label,
      latest: null,
      changePct: null,
      percentile52w: null,
      ma50Deviation: null,
      temperature: null,
      level: null,
      levelLabel: '暂不可用',
      thresholdHint: specs.hint,
      isExtremeFear: false,
      isExtremeGreed: false,
      asOf: snap.asOf,
      source: snap.source,
      error: snap.error,
    }
  }

  const v = snap.latest
  let level: SentimentLevel
  let levelLabel: string
  if (v >= specs.extremeFear) {
    level = 'EXTREME_FEAR'
    levelLabel = '极度恐慌'
  } else if (v >= specs.fear) {
    level = 'FEAR'
    levelLabel = '恐慌升温'
  } else if (v >= specs.neutral) {
    level = 'NEUTRAL'
    levelLabel = '常态区间'
  } else if (v >= specs.greed) {
    level = 'GREED'
    levelLabel = '乐观偏热'
  } else {
    level = 'EXTREME_GREED'
    levelLabel = '极度自满'
  }

  // 波动率越高 → 恐慌越强 → 市场温度越冷（0° = 极度恐慌，100° = 极度自满）
  const rawTemp = 100 - ((v - specs.lowRef) / (specs.highRef - specs.lowRef)) * 100
  const temperature = Math.round(Math.min(100, Math.max(0, rawTemp)) * 10) / 10

  const closes = snap.points.map((p) => p.close).filter((c) => Number.isFinite(c) && c > 0)
  let percentile52w: number | null = null
  let ma50Deviation: number | null = null
  if (closes.length >= 10) {
    const below = closes.filter((c) => c <= v).length
    percentile52w = below / closes.length
    const slice50 = closes.slice(-Math.min(50, closes.length))
    const ma50 = slice50.reduce((s, c) => s + c, 0) / slice50.length
    if (ma50 > 0) ma50Deviation = (v - ma50) / ma50
  }

  return {
    key,
    symbol: snap.symbol,
    label: snap.label,
    latest: v,
    changePct: snap.changePct,
    percentile52w,
    ma50Deviation,
    temperature,
    level,
    levelLabel,
    thresholdHint: specs.hint,
    isExtremeFear: level === 'EXTREME_FEAR',
    isExtremeGreed: level === 'EXTREME_GREED',
    asOf: snap.asOf,
    source: snap.source,
    error: snap.error,
  }
}

export function cnnRatingLabel(score: number | null): { level: SentimentLevel | null; label: string } {
  if (score == null) return { level: null, label: '暂不可用' }
  if (score < 25) return { level: 'EXTREME_FEAR', label: '极度恐慌' }
  if (score < 45) return { level: 'FEAR', label: '恐慌' }
  if (score <= 55) return { level: 'NEUTRAL', label: '中性' }
  if (score <= 75) return { level: 'GREED', label: '贪婪' }
  return { level: 'EXTREME_GREED', label: '极度贪婪' }
}

// ── 2b. 宏观水位与趋势风向解读（独立于便宜度温度，避免「宏观逆风=重仓」方向混淆） ────

export type MacroFactorLevel = 'PRESSURE' | 'TIGHT' | 'NEUTRAL' | 'LOOSE' | 'UNAVAILABLE'

export type MacroWindLevel = 'HEADWIND' | 'NEUTRAL' | 'TAILWIND' | 'UNAVAILABLE'

export interface EvaluatedMacroFactor {
  key: 'tnx' | 'dxy'
  label: string
  latest: number | null
  prevClose: number | null
  /** 10Y 美债较昨收变动（基点 bp）；美元指数为 null */
  deltaBps: number | null
  changePct: number | null
  percentile52w: number | null
  level: MacroFactorLevel
  levelLabel: string
  shortBadge: string
  tone: 'up' | 'amber' | 'dim' | 'down'
  summary: string
  source: string
  asOf: string | null
}

export interface MacroTrendFlag {
  symbol: string
  label: string
  latest: number | null
  ma200: number | null
  ma200Deviation: number | null
  belowMa200: boolean
  statusLabel: string
  tone: 'up' | 'amber' | 'dim' | 'down'
}

export interface MacroEnvironmentEvaluation {
  tnx: EvaluatedMacroFactor
  dxy: EvaluatedMacroFactor
  ndxTrend: MacroTrendFlag | null
  wind: MacroWindLevel
  windLabel: string
  windTone: 'up' | 'amber' | 'dim' | 'down'
  cardSummary: string
  factors: string[]
  pacingAdvice: string
}

function calcPercentile52w(points: DailyClosePoint[], latest: number): number | null {
  const closes = points.map((p) => p.close).filter((c) => Number.isFinite(c) && c > 0)
  if (closes.length < 10) return null
  const below = closes.filter((c) => c <= latest).length
  return below / closes.length
}

function evaluateTnxFactor(snap: MarketDailySnapshot): EvaluatedMacroFactor {
  if (snap.latest == null || !Number.isFinite(snap.latest)) {
    return {
      key: 'tnx',
      label: '10Y 美债收益率',
      latest: null,
      prevClose: null,
      deltaBps: null,
      changePct: null,
      percentile52w: null,
      level: 'UNAVAILABLE',
      levelLabel: '暂不可用',
      shortBadge: '待更新',
      tone: 'dim',
      summary: '长端美债读数暂不可用',
      source: snap.source,
      asOf: snap.asOf,
    }
  }
  const v = snap.latest
  const deltaBps = snap.prevClose != null && Number.isFinite(snap.prevClose)
    ? Math.round((v - snap.prevClose) * 1000) / 10
    : null
  const percentile52w = calcPercentile52w(snap.points, v)

  let level: MacroFactorLevel
  let levelLabel: string
  let shortBadge: string
  let tone: EvaluatedMacroFactor['tone']
  let summary: string
  if (v >= 4.75) {
    level = 'PRESSURE'
    levelLabel = '利率高压'
    shortBadge = '高压'
    tone = 'up'
    summary = '长端利率处于高位，明显压制成长股与黄金估值'
  } else if (v >= 4.25) {
    level = 'TIGHT'
    levelLabel = '利率偏紧'
    shortBadge = '偏紧'
    tone = 'amber'
    summary = '长端利率偏紧，对估值扩张构成一定压制'
  } else if (v >= 3.5) {
    level = 'NEUTRAL'
    levelLabel = '利率中性'
    shortBadge = '中性'
    tone = 'dim'
    summary = '长端利率处于中性区域，对资产定价影响温和'
  } else {
    level = 'LOOSE'
    levelLabel = '利率宽松'
    shortBadge = '宽松'
    tone = 'down'
    summary = '低利率环境利好黄金与科技成长股估值修复'
  }

  return {
    key: 'tnx',
    label: '10Y 美债收益率',
    latest: v,
    prevClose: snap.prevClose,
    deltaBps,
    changePct: snap.changePct,
    percentile52w,
    level,
    levelLabel,
    shortBadge,
    tone,
    summary,
    source: snap.source,
    asOf: snap.asOf,
  }
}

function evaluateDxyFactor(snap: MarketDailySnapshot): EvaluatedMacroFactor {
  if (snap.latest == null || !Number.isFinite(snap.latest)) {
    return {
      key: 'dxy',
      label: '美元指数 DXY',
      latest: null,
      prevClose: null,
      deltaBps: null,
      changePct: null,
      percentile52w: null,
      level: 'UNAVAILABLE',
      levelLabel: '暂不可用',
      shortBadge: '待更新',
      tone: 'dim',
      summary: '美元指数读数暂不可用',
      source: snap.source,
      asOf: snap.asOf,
    }
  }
  const v = snap.latest
  const percentile52w = calcPercentile52w(snap.points, v)

  let level: MacroFactorLevel
  let levelLabel: string
  let shortBadge: string
  let tone: EvaluatedMacroFactor['tone']
  let summary: string
  if (v >= 106) {
    level = 'PRESSURE'
    levelLabel = '美元强势'
    shortBadge = '强势'
    tone = 'up'
    summary = '强美元收紧全球流动性，压制风险偏好与金价'
  } else if (v >= 103) {
    level = 'TIGHT'
    levelLabel = '美元偏强'
    shortBadge = '偏强'
    tone = 'amber'
    summary = '美元偏强，对美股与黄金形成温和逆风'
  } else if (v >= 98) {
    level = 'NEUTRAL'
    levelLabel = '美元中性'
    shortBadge = '中性'
    tone = 'dim'
    summary = '美元运行平稳，汇率层面影响中性'
  } else {
    level = 'LOOSE'
    levelLabel = '美元走弱'
    shortBadge = '走弱'
    tone = 'down'
    summary = '弱美元环境利好黄金与风险资产表现'
  }

  return {
    key: 'dxy',
    label: '美元指数 DXY',
    latest: v,
    prevClose: snap.prevClose,
    deltaBps: null,
    changePct: snap.changePct,
    percentile52w,
    level,
    levelLabel,
    shortBadge,
    tone,
    summary,
    source: snap.source,
    asOf: snap.asOf,
  }
}

function evaluateMa200Trend(snap?: MarketDailySnapshot): MacroTrendFlag | null {
  if (!snap || snap.latest == null) return null
  const valid = snap.points.filter((p) => Number.isFinite(p.close) && p.close > 0)
  if (valid.length < 200) {
    return {
      symbol: snap.symbol,
      label: snap.label,
      latest: snap.latest,
      ma200: null,
      ma200Deviation: null,
      belowMa200: false,
      statusLabel: '年线样本不足',
      tone: 'dim',
    }
  }
  const slice200 = valid.slice(-200)
  const ma200 = slice200.reduce((s, p) => s + p.close, 0) / slice200.length
  const ma200Deviation = ma200 > 0 ? (snap.latest - ma200) / ma200 : null
  const belowMa200 = ma200Deviation != null && ma200Deviation < 0
  let statusLabel: string
  let tone: MacroTrendFlag['tone']
  if (belowMa200) {
    statusLabel = '跌破200日线 · 趋势偏弱'
    tone = 'amber'
  } else if (ma200Deviation != null && ma200Deviation < 0.03) {
    statusLabel = '贴近200日线 · 震荡整理'
    tone = 'dim'
  } else {
    statusLabel = '200日线上方 · 长期多头'
    tone = 'down'
  }
  return {
    symbol: snap.symbol,
    label: snap.label,
    latest: snap.latest,
    ma200,
    ma200Deviation,
    belowMa200,
    statusLabel,
    tone,
  }
}

export function evaluateMacroEnvironment(
  tnxSnap: MarketDailySnapshot,
  dxySnap: MarketDailySnapshot,
  ndxSnap?: MarketDailySnapshot,
): MacroEnvironmentEvaluation {
  const tnx = evaluateTnxFactor(tnxSnap)
  const dxy = evaluateDxyFactor(dxySnap)
  const ndxTrend = evaluateMa200Trend(ndxSnap)

  const available = [tnx, dxy].filter((f) => f.level !== 'UNAVAILABLE')
  const isTightOrPressure = (l: MacroFactorLevel) => l === 'PRESSURE' || l === 'TIGHT'

  let wind: MacroWindLevel
  let windLabel: string
  let windTone: MacroEnvironmentEvaluation['windTone']
  let cardSummary: string

  if (available.length === 0) {
    wind = 'UNAVAILABLE'
    windLabel = '数据待更新'
    windTone = 'dim'
    cardSummary = '美债与美元暂不可用，点击右上角刷新重试'
  } else {
    const tnxPress = isTightOrPressure(tnx.level)
    const dxyPress = isTightOrPressure(dxy.level)
    const hasPressure = available.some((f) => f.level === 'PRESSURE')
    const hasLoose = available.some((f) => f.level === 'LOOSE')

    if (tnxPress && dxyPress) {
      wind = 'HEADWIND'
      windLabel = hasPressure ? '宏观双逆风' : '宏观偏紧'
      windTone = hasPressure ? 'up' : 'amber'
      cardSummary = '高利率与强美元共振压制，逢冷宜拉长分批'
    } else if (tnxPress) {
      wind = 'HEADWIND'
      windLabel = tnx.level === 'PRESSURE' ? '利率逆风' : '温和逆风'
      windTone = tnx.level === 'PRESSURE' ? 'up' : 'amber'
      cardSummary = '10Y 美债偏高施压估值，逢冷分批不一把重仓'
    } else if (dxyPress) {
      wind = 'HEADWIND'
      windLabel = dxy.level === 'PRESSURE' ? '汇率逆风' : '温和逆风'
      windTone = dxy.level === 'PRESSURE' ? 'up' : 'amber'
      cardSummary = '美元偏强压制风险偏好与金价，加仓控节奏'
    } else if (hasLoose) {
      wind = 'TAILWIND'
      windLabel = '宏观顺风'
      windTone = 'down'
      cardSummary = '利率与美元偏宽松，利好黄金与权益修复'
    } else {
      wind = 'NEUTRAL'
      windLabel = '宏观中性'
      windTone = 'dim'
      cardSummary = '利率与美元整体中性，按温度纪律常态执行'
    }
  }

  const factors: string[] = []
  if (tnx.level !== 'UNAVAILABLE') {
    factors.push(`10Y 美债 ${tnx.latest!.toFixed(2)}%（${tnx.levelLabel}）`)
  }
  if (dxy.level !== 'UNAVAILABLE') {
    factors.push(`美元指数 ${dxy.latest!.toFixed(1)}（${dxy.levelLabel}）`)
  }
  if (ndxTrend && ndxTrend.ma200Deviation != null) {
    const pct = `${ndxTrend.ma200Deviation >= 0 ? '+' : ''}${(ndxTrend.ma200Deviation * 100).toFixed(1)}%`
    factors.push(`纳指100 距200日线 ${pct}（${ndxTrend.belowMa200 ? '趋势偏弱' : '年线上方'}）`)
  }

  let pacingAdvice: string
  if (wind === 'UNAVAILABLE') {
    pacingAdvice = '宏观水位暂未返回，先依据估值与恐慌温度执行纪律'
  } else if (wind === 'HEADWIND' && ndxTrend?.belowMa200) {
    pacingAdvice = '宏观逆风且纳指跌破200日线：温度偏冷也建议拉长分批，避免一把重仓'
  } else if (wind === 'HEADWIND') {
    pacingAdvice = '宏观环境偏紧：进入低估区时小步分批建仓，保留现金机动空间'
  } else if (ndxTrend?.belowMa200) {
    pacingAdvice = '纳指处于200日线下方左侧区间：低吸按计划分批，控制单笔上限'
  } else if (wind === 'TAILWIND') {
    pacingAdvice = '宏观流动性偏宽松：可按既定温度纪律正常执行定投或加仓'
  } else {
    pacingAdvice = '宏观与趋势整体平稳：以各市场估值分位和温度纪律为主导'
  }

  return {
    tnx,
    dxy,
    ndxTrend,
    wind,
    windLabel,
    windTone,
    cardSummary,
    factors,
    pacingAdvice,
  }
}

// ── 3. 主流宽基指数「估值与温度红绿灯」 ───────────────────────────────────────

export interface BroadIndexRow {
  symbol: string
  name: string
  market: MarketBucketKey
  marketLabel: string
  latest: number | null
  changePct: number | null
  temperature: number | null
  temperatureBasis: 'VALUATION_AND_TREND' | 'TREND_ONLY' | 'UNAVAILABLE'
  trafficLight: TrafficLight
  trafficLabel: string
  pe: number | null
  pePercentile: number | null
  pb: number | null
  pbPercentile: number | null
  dividendYield: number | null
  percentile250: number | null
  ma120Deviation: number | null
  ma200Deviation: number | null
  drawdownFrom1yHigh: number | null
  trendWindowLabel: string
  matchedHoldings: Array<{ assetId: string; name: string; valueCny: number }>
  matchedValueCny: number
}

const BROAD_INDEX_META: Array<{
  symbol: string
  name: string
  market: MarketBucketKey
  marketLabel: string
  matchPattern: RegExp
}> = [
  { symbol: '^NDX', name: '纳斯达克100', market: 'US_TECH', marketLabel: '美股', matchPattern: /纳斯达克|纳指|QQQ|NDX|159941|513100|017091|017093|161130/i },
  { symbol: '^GSPC', name: '标普500', market: 'US_TECH', marketLabel: '美股', matchPattern: /标普|SP500|SPY|VOO|513500|050025/i },
  { symbol: '^SOX', name: '费城半导体', market: 'US_TECH', marketLabel: '美股', matchPattern: /费城|半导体|SOX|SOXX|芯片/i },
  { symbol: 'sh000300', name: '沪深300', market: 'CN_EQUITY', marketLabel: 'A 股', matchPattern: /沪深300|300ETF|510300|159919|000300/i },
  { symbol: 'sh000905', name: '中证500', market: 'CN_EQUITY', marketLabel: 'A 股', matchPattern: /中证500|500ETF|510500|159922/i },
  { symbol: 'sz399006', name: '创业板指', market: 'CN_EQUITY', marketLabel: 'A 股', matchPattern: /创业板|159915|399006/i },
  { symbol: 'sh000688', name: '科创50', market: 'CN_EQUITY', marketLabel: 'A 股', matchPattern: /科创50|科创板|588000/i },
  { symbol: 'sh000922', name: '中证红利', market: 'CN_EQUITY', marketLabel: 'A 股', matchPattern: /红利|高股息|515080|510880/i },
  { symbol: '^HSI', name: '恒生指数', market: 'HK_EQUITY', marketLabel: '港股', matchPattern: /恒生指数|恒指|159920|2800/i },
  { symbol: '^HSTECH', name: '恒生科技', market: 'HK_EQUITY', marketLabel: '港股', matchPattern: /恒生科技|恒科|513180|513130|3033|中概/i },
  { symbol: 'AU9999', name: '黄金 Au99.99', market: 'GOLD', marketLabel: '黄金', matchPattern: /黄金|AU9999|518880|518800|159934|积存金/i },
]

export function buildBroadIndexRows(
  raw: GlobalMarketThermometerRaw,
  holdings: ThermometerHolding[],
  rules: ThermometerDisciplineRules = DEFAULT_DISCIPLINE_RULES,
): BroadIndexRow[] {
  return BROAD_INDEX_META.map((meta) => {
    const snap = raw.indices[meta.symbol]
    const val: IndexValuationItem | undefined = raw.valuations[meta.symbol]
    // 黄金无 PE/PB 估值锚，拉长至近 3 年（750 交易日）窗口避免把冲高回调误判为冰点
    const isGold = meta.symbol === 'AU9999'
    const trend = snap
      ? computeSeriesTrendTemperature(snap.points, snap.latest, { windowDays: isGold ? 750 : 250 })
      : null

    const valParts = [val?.pePercentile, val?.pbPercentile].filter((x): x is number => x != null && Number.isFinite(x))
    const valTemp = valParts.length > 0 ? (valParts.reduce((s, x) => s + x, 0) / valParts.length) * 100 : null

    let temperature: number | null = null
    let basis: BroadIndexRow['temperatureBasis'] = 'UNAVAILABLE'
    if (valTemp != null && trend != null) {
      temperature = Math.round((valTemp * 0.6 + trend.temperature * 0.4) * 10) / 10
      basis = 'VALUATION_AND_TREND'
    } else if (trend != null) {
      temperature = trend.temperature
      basis = 'TREND_ONLY'
    } else if (valTemp != null) {
      temperature = Math.round(valTemp * 10) / 10
      basis = 'VALUATION_AND_TREND'
    }

    let trafficLight: TrafficLight = 'UNKNOWN'
    let trafficLabel = '待更新'
    if (temperature != null) {
      if (temperature < rules.fearMax) {
        trafficLight = 'GREEN'
        trafficLabel = temperature < rules.extremeFearMax ? '绿灯 · 冰点低估' : '绿灯 · 低估播种'
      } else if (temperature < rules.neutralMax) {
        trafficLight = 'YELLOW'
        trafficLabel = '黄灯 · 合理持有'
      } else {
        trafficLight = 'RED'
        trafficLabel = temperature >= rules.greedMax ? '红灯 · 极度过热' : '红灯 · 偏热谨慎'
      }
    }

    const matchedHoldings = holdings
      .filter((h) => h.valueCny > 0 && (meta.matchPattern.test(h.name) || meta.matchPattern.test(h.symbol) || (meta.symbol === 'AU9999' && h.cls === 'GOLD')))
      .map((h) => ({ assetId: h.assetId, name: h.name, valueCny: h.valueCny }))
      .sort((a, b) => b.valueCny - a.valueCny)

    return {
      symbol: meta.symbol,
      name: meta.name,
      market: meta.market,
      marketLabel: meta.marketLabel,
      latest: snap?.latest ?? null,
      changePct: snap?.changePct ?? null,
      temperature,
      temperatureBasis: basis,
      trafficLight,
      trafficLabel,
      pe: val?.pe ?? null,
      pePercentile: val?.pePercentile ?? null,
      pb: val?.pb ?? null,
      pbPercentile: val?.pbPercentile ?? null,
      dividendYield: val?.dividendYield ?? null,
      percentile250: trend?.percentile250 ?? null,
      ma120Deviation: trend?.maDeviation ?? null,
      ma200Deviation: trend?.ma200Deviation ?? null,
      drawdownFrom1yHigh: trend?.drawdownFrom1yHigh ?? null,
      trendWindowLabel: isGold ? '3年' : '1年',
      matchedHoldings,
      matchedValueCny: matchedHoldings.reduce((s, h) => s + h.valueCny, 0),
    }
  })
}

// ── 4. 「市场温度 × 我的持仓」对照矩阵 ────────────────────────────────────────

export interface MarketExposureRow {
  bucket: MarketBucketKey
  label: string
  subtitle: string
  marketTemperature: number | null
  sentimentLabel: string
  sentimentDetail: string
  isExtremeFear: boolean
  isOverheated: boolean
  valueCny: number
  weightOfInvestable: number // 0..1
  costCny: number
  unrealizedCny: number
  unrealizedPct: number | null
  holdingCount: number
  actionVerdict: string
  actionTone: 'info' | 'down' | 'dim' | 'amber' | 'up'
  dcaMultiplier: number | null
  holdings: Array<{ assetId: string; name: string; symbol: string; valueCny: number; unrealizedPct: number | null }>
}

export function buildMarketExposureMatrix(
  holdings: ThermometerHolding[],
  broadIndices: BroadIndexRow[],
  gauges: { vxn: EvaluatedVolatilityGauge; vix: EvaluatedVolatilityGauge; gvz: EvaluatedVolatilityGauge },
  cnnScore: number | null,
  rules: ThermometerDisciplineRules = DEFAULT_DISCIPLINE_RULES,
): {
  rows: MarketExposureRow[]
  investableTotalCny: number
  cashTotalCny: number
  cashRatio: number
  equityRatio: number
  aShareTemperature: number | null
} {
  const investable = holdings.filter((h) => h.valueCny > 0 && h.cls !== 'REAL_ESTATE')
  const investableTotalCny = investable.reduce((s, h) => s + h.valueCny, 0)

  const avgTemp = (symbols: string[]): number | null => {
    const vals = broadIndices
      .filter((r) => symbols.includes(r.symbol) && r.temperature != null)
      .map((r) => r.temperature as number)
    return vals.length > 0 ? Math.round((vals.reduce((s, v) => s + v, 0) / vals.length) * 10) / 10 : null
  }

  // 美股温度综合：优先结合 VXN、CNN 恐贪、纳指/标普趋势温度
  const usIndexTemp = avgTemp(['^NDX', '^GSPC'])
  const usParts = [gauges.vxn.temperature, cnnScore, usIndexTemp].filter((v): v is number => v != null)
  const usTemp = usParts.length > 0 ? Math.round((usParts.reduce((s, v) => s + v, 0) / usParts.length) * 10) / 10 : null
  const aShareTemperature = avgTemp(['sh000300', 'sh000905', 'sz399006', 'sh000688'])
  const hkTemp = avgTemp(['^HSI', '^HSTECH'])
  const goldTemp = avgTemp(['AU9999'])

  const bucketSpecs: Array<{
    bucket: MarketBucketKey
    label: string
    subtitle: string
    temp: number | null
    detail: string
    forceExtremeFear?: boolean
  }> = [
    {
      bucket: 'US_TECH',
      label: '美股 / 纳斯达克',
      subtitle: '含美股个股、ETF 及 QDII 纳指/标普基金',
      temp: usTemp,
      detail: [
        gauges.vxn.latest != null ? `VXN ${gauges.vxn.latest.toFixed(1)}` : null,
        cnnScore != null ? `CNN ${Math.round(cnnScore)}` : null,
      ].filter(Boolean).join(' · ') || '美股宽基趋势',
      forceExtremeFear: gauges.vxn.isExtremeFear || (cnnScore != null && cnnScore < 20),
    },
    {
      bucket: 'CN_EQUITY',
      label: 'A 股核心与宽基',
      subtitle: '沪深个股、A 股 ETF 与偏股基金',
      temp: aShareTemperature,
      detail: '沪深300 / 中证500 / 创业板 / 科创50 综合',
    },
    {
      bucket: 'HK_EQUITY',
      label: '港股 / 恒生科技',
      subtitle: '港股标的与恒生/中概基金',
      temp: hkTemp,
      detail: '恒生指数 / 恒生科技综合',
    },
    {
      bucket: 'GOLD',
      label: '黄金避险',
      subtitle: '上金所 Au99.99 / 黄金 ETF / 积存金',
      temp: goldTemp,
      detail: gauges.gvz.latest != null ? `GVZ ${gauges.gvz.latest.toFixed(1)} · Au99.99 近3年趋势` : 'Au99.99 近3年价格趋势',
    },
    {
      bucket: 'CASH',
      label: '现金弹药（Dry Powder）',
      subtitle: '人民币/外币活期与货币基金，随时可部署',
      temp: null,
      detail: '流动性储备',
    },
  ]

  const grouped = new Map<MarketBucketKey, ThermometerHolding[]>()
  for (const h of investable) {
    const b = classifyHoldingMarketBucket(h)
    const arr = grouped.get(b) ?? []
    arr.push(h)
    grouped.set(b, arr)
  }

  const rows: MarketExposureRow[] = bucketSpecs.map((spec) => {
    const list = (grouped.get(spec.bucket) ?? []).sort((a, b) => b.valueCny - a.valueCny)
    const valueCny = list.reduce((s, h) => s + h.valueCny, 0)
    const costCny = list.reduce((s, h) => s + (h.costCny ?? 0), 0)
    const unrealizedCny = list.reduce((s, h) => s + (h.unrealizedCny ?? 0), 0)
    const unrealizedPct = costCny > 0 ? unrealizedCny / costCny : null
    const weightOfInvestable = investableTotalCny > 0 ? valueCny / investableTotalCny : 0

    if (spec.bucket === 'CASH') {
      const cashNote =
        weightOfInvestable >= 0.4
          ? '子弹非常充裕，恐慌区可积极分批建仓'
          : weightOfInvestable >= 0.2
            ? '子弹健康，保留逢跌加仓机动空间'
            : '现金偏少，建议控制追高节奏'
      return {
        bucket: 'CASH',
        label: spec.label,
        subtitle: spec.subtitle,
        marketTemperature: null,
        sentimentLabel: '流动性弹药',
        sentimentDetail: spec.detail,
        isExtremeFear: false,
        isOverheated: false,
        valueCny,
        weightOfInvestable,
        costCny,
        unrealizedCny: 0,
        unrealizedPct: null,
        holdingCount: list.length,
        actionVerdict: cashNote,
        actionTone: 'dim',
        dcaMultiplier: null,
        holdings: list.map((h) => ({
          assetId: h.assetId,
          name: h.name,
          symbol: h.symbol,
          valueCny: h.valueCny,
          unrealizedPct: h.unrealizedPct ?? null,
        })),
      }
    }

    const temp = spec.temp
    const tier = temp != null ? resolveDisciplineTier(temp, rules) : null
    const isExtremeFear = Boolean(spec.forceExtremeFear || (tier && tier.zone === 'FREEZING'))
    const isOverheated = Boolean(tier && tier.zone === 'OVERHEATED')

    let actionVerdict = '等待行情数据更新'
    let actionTone: MarketExposureRow['actionTone'] = 'dim'
    if (tier) {
      if (isExtremeFear) {
        actionVerdict = weightOfInvestable < 0.15
          ? `极度恐慌 + 轻仓 → 优先动用现金加仓（${tier.dcaMultiplier}x）`
          : `极度恐慌区 → 坚守筹码，逢急跌分批补仓（${tier.dcaMultiplier}x）`
        actionTone = 'info'
      } else if (tier.zone === 'COOL') {
        actionVerdict = `偏冷低估 → 适合定投加码（${tier.dcaMultiplier}x）`
        actionTone = 'down'
      } else if (tier.zone === 'NEUTRAL') {
        actionVerdict = `常温均衡 → 保持现有配置与常规节奏（${tier.dcaMultiplier}x）`
        actionTone = 'dim'
      } else if (tier.zone === 'WARM') {
        actionVerdict = weightOfInvestable > 0.25
          ? '偏热且仓位较重 → 暂停追高，可适度止盈再平衡'
          : `偏热区间 → 缩减定投（${tier.dcaMultiplier}x），不追涨`
        actionTone = 'amber'
      } else {
        actionVerdict = valueCny > 0
          ? '极度过热 → 建议分批止盈，将浮盈落袋为现金'
          : '极度过热 → 空仓观望，切忌高位接盘'
        actionTone = 'up'
      }
    }

    return {
      bucket: spec.bucket,
      label: spec.label,
      subtitle: spec.subtitle,
      marketTemperature: temp,
      sentimentLabel: isExtremeFear ? '极度恐慌' : (tier?.label ?? '暂不可用'),
      sentimentDetail: spec.detail,
      isExtremeFear,
      isOverheated,
      valueCny,
      weightOfInvestable,
      costCny,
      unrealizedCny,
      unrealizedPct,
      holdingCount: list.length,
      actionVerdict,
      actionTone,
      dcaMultiplier: tier?.dcaMultiplier ?? null,
      holdings: list.map((h) => ({
        assetId: h.assetId,
        name: h.name,
        symbol: h.symbol,
        valueCny: h.valueCny,
        unrealizedPct: h.unrealizedPct ?? null,
      })),
    }
  })

  const cashRow = rows.find((r) => r.bucket === 'CASH')
  const cashTotalCny = cashRow?.valueCny ?? 0
  const cashRatio = investableTotalCny > 0 ? cashTotalCny / investableTotalCny : 0
  const equityRatio = Math.max(0, 1 - cashRatio)

  return { rows, investableTotalCny, cashTotalCny, cashRatio, equityRatio, aShareTemperature }
}

// ── 5. 现金弹药分配试算器（本地纯函数，不改账本） ─────────────────────────────

export interface CashDeploymentItem {
  bucket: MarketBucketKey
  label: string
  marketTemperature: number | null
  currentWeight: number
  amountCny: number
  sharePct: number
  reason: string
}

export interface CashDeploymentPlan {
  deployAmountCny: number
  allocatedCny: number
  reservedCashCny: number
  items: CashDeploymentItem[]
}

export function simulateCashDeployment(
  deployAmountCny: number,
  matrixRows: MarketExposureRow[],
  rules: ThermometerDisciplineRules = DEFAULT_DISCIPLINE_RULES,
): CashDeploymentPlan {
  const safeDeploy = Number.isFinite(deployAmountCny) && deployAmountCny > 0 ? deployAmountCny : 0
  const candidates = matrixRows.filter((r) => r.bucket !== 'CASH')

  if (safeDeploy <= 0 || candidates.length === 0) {
    return { deployAmountCny: safeDeploy, allocatedCny: 0, reservedCashCny: safeDeploy, items: [] }
  }

  // 计算每个非现金市场的机会得分：温度越冷、恐慌越深、当前仓位越轻 → 得分越高；过热区得分 0
  const scored = candidates.map((row) => {
    const temp = row.marketTemperature
    if (temp == null) {
      return { row, score: 0, reason: '缺少温度数据，暂不分配' }
    }
    if (temp >= rules.greedMax) {
      return { row, score: 0, reason: `当前 ${temp.toFixed(1)}° 处于过热区，按纪律不追加` }
    }
    const tier = resolveDisciplineTier(temp, rules)
    if (tier.dcaMultiplier <= 0) {
      return { row, score: 0, reason: '当前区间定投倍数为 0x，按纪律观望' }
    }
    // 越冷基础分越高，叠加定投倍数与轻仓加分
    const coldness = Math.max(5, 100 - temp)
    const lightWeightBoost = 1 + Math.max(0, 0.35 - row.weightOfInvestable)
    const fearBonus = row.isExtremeFear ? 1.45 : 1
    const score = coldness * tier.dcaMultiplier * lightWeightBoost * fearBonus

    const reason = row.isExtremeFear
      ? `极度恐慌（${temp.toFixed(1)}°）× ${tier.dcaMultiplier}x 倍数，重点低吸`
      : temp < rules.fearMax
        ? `低估偏冷（${temp.toFixed(1)}°）× ${tier.dcaMultiplier}x 倍数，逢跌配置`
        : temp < rules.neutralMax
          ? `常温均衡（${temp.toFixed(1)}°）× ${tier.dcaMultiplier}x 常规配比`
          : `偏热区（${temp.toFixed(1)}°）仅分配少量 ${tier.dcaMultiplier}x`
    return { row, score, reason }
  })

  const totalScore = scored.reduce((s, x) => s + x.score, 0)
  if (totalScore <= 0) {
    return {
      deployAmountCny: safeDeploy,
      allocatedCny: 0,
      reservedCashCny: safeDeploy,
      items: scored.map(({ row, reason }) => ({
        bucket: row.bucket,
        label: row.label,
        marketTemperature: row.marketTemperature,
        currentWeight: row.weightOfInvestable,
        amountCny: 0,
        sharePct: 0,
        reason,
      })),
    }
  }

  // 若所有市场都处于偏热/常温，保留部分现金防追高
  const allWarm = scored.every((s) => (s.row.marketTemperature ?? 50) >= rules.neutralMax)
  const effectiveDeploy = allWarm ? Math.round(safeDeploy * 0.5) : safeDeploy

  let running = 0
  const items: CashDeploymentItem[] = scored.map(({ row, score, reason }, idx) => {
    if (score <= 0) {
      return {
        bucket: row.bucket,
        label: row.label,
        marketTemperature: row.marketTemperature,
        currentWeight: row.weightOfInvestable,
        amountCny: 0,
        sharePct: 0,
        reason,
      }
    }
    const share = score / totalScore
    const isLastPositive = scored.slice(idx + 1).every((x) => x.score <= 0)
    const amountCny = isLastPositive ? Math.max(0, Math.round(effectiveDeploy - running)) : Math.round(effectiveDeploy * share)
    running += amountCny
    return {
      bucket: row.bucket,
      label: row.label,
      marketTemperature: row.marketTemperature,
      currentWeight: row.weightOfInvestable,
      amountCny,
      sharePct: safeDeploy > 0 ? amountCny / safeDeploy : 0,
      reason,
    }
  })

  return {
    deployAmountCny: safeDeploy,
    allocatedCny: running,
    reservedCashCny: Math.max(0, Math.round(safeDeploy - running)),
    items,
  }
}

// ── 6. 1 年情绪曲线 + 个人买卖流水打点 ────────────────────────────────────────

export interface TradeMarkerInput {
  date: string
  type: 'BUY' | 'SELL'
  amountCny: number
  assetName: string
}

export interface SentimentHistoryPoint {
  date: string
  cnnScore: number | null
  vxn: number | null
  vix: number | null
  buyAmountCny: number
  sellAmountCny: number
  tradeSummary: string | null
}

export function buildSentimentHistoryWithTrades(
  cnnHistory: Array<{ date: string; score: number }>,
  vxnPoints: DailyClosePoint[],
  vixPoints: DailyClosePoint[],
  trades: TradeMarkerInput[],
): SentimentHistoryPoint[] {
  const dateSet = new Set<string>()
  const cnnMap = new Map<string, number>()
  const vxnMap = new Map<string, number>()
  const vixMap = new Map<string, number>()

  for (const p of cnnHistory) {
    dateSet.add(p.date)
    cnnMap.set(p.date, p.score)
  }
  for (const p of vxnPoints) {
    dateSet.add(p.date)
    vxnMap.set(p.date, Math.round(p.close * 100) / 100)
  }
  for (const p of vixPoints) {
    dateSet.add(p.date)
    vixMap.set(p.date, Math.round(p.close * 100) / 100)
  }

  const dates = [...dateSet].sort((a, b) => a.localeCompare(b))
  if (dates.length === 0) return []
  const minDate = dates[0]

  const tradeByDate = new Map<string, { buy: number; sell: number; notes: string[] }>()
  for (const t of trades) {
    if (t.date < minDate) continue
    const cur = tradeByDate.get(t.date) ?? { buy: 0, sell: 0, notes: [] }
    if (t.type === 'BUY') {
      cur.buy += t.amountCny
      cur.notes.push(`买入 ${t.assetName}`)
    } else {
      cur.sell += t.amountCny
      cur.notes.push(`卖出 ${t.assetName}`)
    }
    tradeByDate.set(t.date, cur)
  }

  // 向前填充最近交易日值，避免不同时区/休市造成曲线断裂
  let lastCnn: number | null = null
  let lastVxn: number | null = null
  let lastVix: number | null = null

  return dates.map((date) => {
    if (cnnMap.has(date)) lastCnn = cnnMap.get(date)!
    if (vxnMap.has(date)) lastVxn = vxnMap.get(date)!
    if (vixMap.has(date)) lastVix = vixMap.get(date)!
    const tr = tradeByDate.get(date)
    const uniqueNotes = tr ? [...new Set(tr.notes)].slice(0, 3) : []
    return {
      date,
      cnnScore: lastCnn,
      vxn: lastVxn,
      vix: lastVix,
      buyAmountCny: tr?.buy ?? 0,
      sellAmountCny: tr?.sell ?? 0,
      tradeSummary: uniqueNotes.length > 0 ? uniqueNotes.join('、') : null,
    }
  })
}
