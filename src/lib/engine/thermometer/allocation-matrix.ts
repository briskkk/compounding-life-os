// 市场温度计：宽基估值红绿灯、持仓情绪矩阵、现金弹药试算与历史情绪曲线
import type {
  DailyClosePoint,
  GlobalMarketThermometerRaw,
  IndexValuationItem,
} from '@/lib/market/thermometer-data'
import {
  DEFAULT_DISCIPLINE_RULES,
  normalizeDisciplineRules,
  resolveDisciplineTier,
  type DisciplineTier,
  type MarketBucketKey,
  type SentimentLevel,
  type TemperatureZone,
  type ThermometerDisciplineRules,
  type ThermometerHolding,
  type TrafficLight,
} from './discipline'
import { classifyHoldingMarketBucket, computeSeriesTrendTemperature } from './holdings'
import { cnnRatingLabel, evaluateVolatilityGauge, type EvaluatedVolatilityGauge } from './macro-sentiment'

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

