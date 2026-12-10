/**
 * 黑天鹅压力实验室引擎（纯函数）：
 * 将历史极端危机剧本或自定义冲击参数映射到当前真实持仓与负债，
 * 计算极端回撤金额、尾部亏损 Top 5 标的、危机后负债率与现金生存月数。
 */

export interface StressShocks {
  cnEquity: number // e.g. -0.22
  usEquity: number // e.g. -0.33
  hkEquity: number // e.g. -0.40
  gold: number // e.g. +0.05
  realEstate: number // e.g. -0.10
  fxUsd: number // e.g. +0.08
}

export interface StressPreset {
  id: string
  name: string
  period: string
  description: string
  shocks: StressShocks
}

export const STRESS_PRESETS: StressPreset[] = [
  {
    id: 'crisis-2022',
    name: '2022 全球加息与科技股熊市',
    period: '2022-01 — 2022-10',
    description: '美联储激进加息，美股纳指与港股科技深度回调，美元走强、黄金相对抗跌。',
    shocks: { cnEquity: -0.22, usEquity: -0.33, hkEquity: -0.40, gold: 0.05, realEstate: -0.05, fxUsd: 0.08 },
  },
  {
    id: 'crisis-2020',
    name: '2020 全球流动性熔断',
    period: '2020-02 — 2020-03',
    description: '极端恐慌下的全市场流动性抽离，风险资产与避险资产短期同跌。',
    shocks: { cnEquity: -0.16, usEquity: -0.32, hkEquity: -0.25, gold: -0.08, realEstate: 0, fxUsd: 0.02 },
  },
  {
    id: 'crisis-2018',
    name: '2018 A 股去杠杆熊市',
    period: '2018-01 — 2018-12',
    description: '境内金融去杠杆叠加外部贸易摩擦，A 股与港股普跌，美股小幅震荡。',
    shocks: { cnEquity: -0.30, usEquity: -0.06, hkEquity: -0.18, gold: 0.02, realEstate: 0, fxUsd: 0.05 },
  },
  {
    id: 'crisis-2008',
    name: '2008 金融危机极端情景',
    period: '2008-01 — 2008-11',
    description: '百年一遇系统性金融危机，全球权益腰斩、不动产承压、黄金发挥避险属性。',
    shocks: { cnEquity: -0.55, usEquity: -0.45, hkEquity: -0.52, gold: 0.15, realEstate: -0.15, fxUsd: 0.03 },
  },
]

export interface StressHoldingInput {
  assetId: string
  name: string
  symbol: string
  cls: string
  currency: string
  valueCny: number
  investable: boolean
}

export interface StressRiskItem {
  assetId: string
  name: string
  symbol: string
  bucket: string
  currentValue: number
  shockPct: number
  impactCny: number
  lossShare: number
}

export interface StressTestResult {
  totalAssetsBefore: number
  totalAssetsAfter: number
  netWorthBefore: number
  netWorthAfter: number
  netWorthImpact: number
  netWorthImpactPct: number
  investableBefore: number
  investableAfter: number
  investableImpact: number
  investableImpactPct: number
  debtRatioAfter: number
  cashRunwayMonths: number | null
  topRisks: StressRiskItem[]
}

function classifyShock(h: StressHoldingInput, shocks: StressShocks): { bucket: string; pct: number } {
  const upper = `${h.symbol} ${h.name}`.toUpperCase()
  if (h.cls === 'CASH') {
    if (h.currency === 'USD') return { bucket: '美元现金', pct: shocks.fxUsd }
    return { bucket: '本币现金', pct: 0 }
  }
  if (h.cls === 'GOLD') return { bucket: '黄金避险', pct: shocks.gold }
  if (h.cls === 'REAL_ESTATE') return { bucket: '不动产', pct: shocks.realEstate }
  if (h.currency === 'USD' || /纳指|纳斯达克|标普|QQQ|SPY|VOO|海外|美国/.test(upper)) {
    const combined = (1 + shocks.usEquity) * (1 + shocks.fxUsd) - 1
    return { bucket: '美股/海外权益', pct: combined }
  }
  if (h.currency === 'HKD' || /恒生|港股|中概|HSI|HK/.test(upper)) {
    return { bucket: '港股/中概权益', pct: shocks.hkEquity }
  }
  return { bucket: 'A 股权益', pct: shocks.cnEquity }
}

export function runStressTest(params: {
  holdings: StressHoldingInput[]
  liabilities: number
  cashCny: number
  monthlyExpense: number
  shocks: StressShocks
}): StressTestResult {
  let totalAssetsBefore = 0
  let totalAssetsAfter = 0
  let investableBefore = 0
  let investableAfter = 0

  const impacts: Array<Omit<StressRiskItem, 'lossShare'>> = []

  for (const h of params.holdings) {
    if (h.valueCny <= 0) continue
    const { bucket, pct } = classifyShock(h, params.shocks)
    const impactCny = h.valueCny * pct
    const after = Math.max(0, h.valueCny + impactCny)
    totalAssetsBefore += h.valueCny
    totalAssetsAfter += after
    if (h.investable) {
      investableBefore += h.valueCny
      investableAfter += after
    }
    impacts.push({
      assetId: h.assetId,
      name: h.name,
      symbol: h.symbol,
      bucket,
      currentValue: h.valueCny,
      shockPct: pct,
      impactCny,
    })
  }

  const netWorthBefore = totalAssetsBefore - params.liabilities
  const netWorthAfter = totalAssetsAfter - params.liabilities
  const netWorthImpact = netWorthAfter - netWorthBefore
  const investableImpact = investableAfter - investableBefore

  const totalLoss = impacts.filter((i) => i.impactCny < 0).reduce((s, i) => s + Math.abs(i.impactCny), 0)
  const topRisks: StressRiskItem[] = impacts
    .filter((i) => i.impactCny < 0)
    .sort((a, b) => a.impactCny - b.impactCny)
    .slice(0, 5)
    .map((i) => ({
      ...i,
      lossShare: totalLoss > 0 ? Math.abs(i.impactCny) / totalLoss : 0,
    }))

  return {
    totalAssetsBefore,
    totalAssetsAfter,
    netWorthBefore,
    netWorthAfter,
    netWorthImpact,
    netWorthImpactPct: netWorthBefore > 0 ? netWorthImpact / netWorthBefore : 0,
    investableBefore,
    investableAfter,
    investableImpact,
    investableImpactPct: investableBefore > 0 ? investableImpact / investableBefore : 0,
    debtRatioAfter: totalAssetsAfter > 0 ? params.liabilities / totalAssetsAfter : 0,
    cashRunwayMonths: params.monthlyExpense > 0 ? Math.floor(params.cashCny / params.monthlyExpense) : null,
    topRisks,
  }
}
