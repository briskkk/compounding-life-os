// 市场温度计：核心类型与「温度 → 定投倍数 / 权益仓位」纪律规则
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
