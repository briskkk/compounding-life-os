// 市场温度计：恐慌波动率指标（VXN/VIX/GVZ）、CNN 恐贪与宏观环境评估
import type {
  DailyClosePoint,
  GlobalMarketThermometerRaw,
  MarketDailySnapshot,
} from '@/lib/market/thermometer-data'
import type { SentimentLevel } from './discipline'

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
