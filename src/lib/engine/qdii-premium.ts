// 海外宽基 QDII ETF 溢价率监控与建仓决策引擎（纯函数，零外部依赖）
// 覆盖：双口径溢价（交易所 IOPV + 美股期货实时修正）、流动性过滤、同指数最优与换仓价差、
// 1 年历史溢价率分位（跨时区 T-1 净值对齐）、以及「场内溢价 vs 场外限额」建仓试算。

export type QdiiIndexGroup = 'NDX' | 'SP500' | 'CUSTOM'

export interface QdiiRegistryEntry {
  symbol: string
  fallbackName: string
  indexGroup: Exclude<QdiiIndexGroup, 'CUSTOM'>
  issuer: string
}

/** 默认聚焦：主流高流动性纳斯达克100 与 标普500 场内 QDII ETF */
export const DEFAULT_QDII_ETFS: readonly QdiiRegistryEntry[] = [
  // 纳斯达克 100
  { symbol: '513100', fallbackName: '纳指ETF国泰', indexGroup: 'NDX', issuer: '国泰' },
  { symbol: '159941', fallbackName: '纳指ETF广发', indexGroup: 'NDX', issuer: '广发' },
  { symbol: '513300', fallbackName: '纳斯达克ETF华夏', indexGroup: 'NDX', issuer: '华夏' },
  { symbol: '159632', fallbackName: '纳斯达克ETF华安', indexGroup: 'NDX', issuer: '华安' },
  { symbol: '159501', fallbackName: '纳指ETF嘉实', indexGroup: 'NDX', issuer: '嘉实' },
  { symbol: '159659', fallbackName: '纳斯达克100ETF招商', indexGroup: 'NDX', issuer: '招商' },
  { symbol: '513110', fallbackName: '纳指ETF华泰柏瑞', indexGroup: 'NDX', issuer: '华泰柏瑞' },
  { symbol: '513390', fallbackName: '纳指100ETF博时', indexGroup: 'NDX', issuer: '博时' },
  { symbol: '513870', fallbackName: '纳指ETF富国', indexGroup: 'NDX', issuer: '富国' },
  // 标普 500
  { symbol: '513500', fallbackName: '标普500ETF博时', indexGroup: 'SP500', issuer: '博时' },
  { symbol: '513650', fallbackName: '标普500ETF南方', indexGroup: 'SP500', issuer: '南方' },
  { symbol: '159655', fallbackName: '标普500ETF华夏', indexGroup: 'SP500', issuer: '华夏' },
  { symbol: '159612', fallbackName: '标普500ETF国泰', indexGroup: 'SP500', issuer: '国泰' },
] as const

export const DEFAULT_QDII_SYMBOL_SET = new Set(DEFAULT_QDII_ETFS.map((item) => item.symbol))

export const QDII_GROUP_LABEL: Record<QdiiIndexGroup, string> = {
  NDX: '纳斯达克 100',
  SP500: '标普 500',
  CUSTOM: '自定义关注',
}

export interface QdiiCustomWatchItem {
  symbol: string
  group: QdiiIndexGroup
}

export interface QdiiOffExchangeQuotaItem {
  id: string
  name: string
  code?: string
  indexGroup: 'NDX' | 'SP500'
  dailyLimitCny: number
  enabled: boolean
}

export interface QdiiPremiumConfig {
  /** 合理可买溢价上限（%，默认 1.5） */
  buyMaxPct: number
  /** 偏高谨慎溢价上限（%，默认 4.0） */
  cautionMaxPct: number
  /** 停买警戒溢价上限（%，默认 6.0） */
  alertMinPct: number
  /** 最低日成交额门槛（万元，默认 5000） */
  minTurnoverWan: number
  /** 同指数换仓价差提醒阈值（%，默认 2.0） */
  switchSpreadMinPct: number
  /** 海外宽基目标总仓位（%，默认 50） */
  targetOverseasPct: number
  /** 海外宽基内部纳指配比（%，默认 50，其余归标普） */
  ndxShareOfOverseasPct: number
  /** 自定义关注 ETF 代码（最多 20 只） */
  customWatchlist: QdiiCustomWatchItem[]
  /** 场外 QDII 申购限额清单（用于建仓测算） */
  offExchangeQuotas: QdiiOffExchangeQuotaItem[]
}

export const DEFAULT_QDII_OFF_EXCHANGE_QUOTAS: QdiiOffExchangeQuotaItem[] = [
  { id: 'ndx-default-1', name: '纳指100场外通道（合计）', indexGroup: 'NDX', dailyLimitCny: 1000, enabled: true },
  { id: 'sp500-default-1', name: '标普500场外通道（合计）', indexGroup: 'SP500', dailyLimitCny: 1000, enabled: true },
]

export const DEFAULT_QDII_CONFIG: QdiiPremiumConfig = {
  buyMaxPct: 1.5,
  cautionMaxPct: 4.0,
  alertMinPct: 6.0,
  minTurnoverWan: 5000,
  switchSpreadMinPct: 2.0,
  targetOverseasPct: 50,
  ndxShareOfOverseasPct: 50,
  customWatchlist: [],
  offExchangeQuotas: DEFAULT_QDII_OFF_EXCHANGE_QUOTAS,
}

export function normalizeQdiiConfig(input?: Partial<QdiiPremiumConfig> | null): QdiiPremiumConfig {
  if (!input || typeof input !== 'object') {
    return {
      ...DEFAULT_QDII_CONFIG,
      customWatchlist: [],
      offExchangeQuotas: DEFAULT_QDII_OFF_EXCHANGE_QUOTAS.map((item) => ({ ...item })),
    }
  }
  const clamp = (v: unknown, min: number, max: number, fallback: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback

  const buyMaxPct = clamp(input.buyMaxPct, 0, 15, DEFAULT_QDII_CONFIG.buyMaxPct)
  const cautionMaxPct = clamp(input.cautionMaxPct, buyMaxPct + 0.5, 25, DEFAULT_QDII_CONFIG.cautionMaxPct)
  const alertMinPct = clamp(input.alertMinPct, cautionMaxPct + 0.5, 40, DEFAULT_QDII_CONFIG.alertMinPct)
  const minTurnoverWan = clamp(input.minTurnoverWan, 0, 500_000, DEFAULT_QDII_CONFIG.minTurnoverWan)
  const switchSpreadMinPct = clamp(input.switchSpreadMinPct, 0.2, 20, DEFAULT_QDII_CONFIG.switchSpreadMinPct)
  const targetOverseasPct = clamp(input.targetOverseasPct, 0, 100, DEFAULT_QDII_CONFIG.targetOverseasPct)
  const ndxShareOfOverseasPct = clamp(input.ndxShareOfOverseasPct, 0, 100, DEFAULT_QDII_CONFIG.ndxShareOfOverseasPct)

  const seenSymbols = new Set<string>()
  const customWatchlist: QdiiCustomWatchItem[] = []
  if (Array.isArray(input.customWatchlist)) {
    for (const raw of input.customWatchlist) {
      if (!raw || typeof raw !== 'object') continue
      const symbol = typeof raw.symbol === 'string' ? raw.symbol.trim() : ''
      if (!/^\d{6}$/.test(symbol) || DEFAULT_QDII_SYMBOL_SET.has(symbol) || seenSymbols.has(symbol)) continue
      const group: QdiiIndexGroup = raw.group === 'NDX' || raw.group === 'SP500' ? raw.group : 'CUSTOM'
      seenSymbols.add(symbol)
      customWatchlist.push({ symbol, group })
      if (customWatchlist.length >= 20) break
    }
  }

  const offExchangeQuotas: QdiiOffExchangeQuotaItem[] = []
  if (Array.isArray(input.offExchangeQuotas)) {
    const seenIds = new Set<string>()
    for (const raw of input.offExchangeQuotas) {
      if (!raw || typeof raw !== 'object') continue
      const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 40) : ''
      if (!name) continue
      const idBase = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 40) : `q-${offExchangeQuotas.length + 1}`
      const id = seenIds.has(idBase) ? `${idBase}-${offExchangeQuotas.length + 1}` : idBase
      seenIds.add(id)
      const code = typeof raw.code === 'string' && /^\d{6}$/.test(raw.code.trim()) ? raw.code.trim() : undefined
      const indexGroup: 'NDX' | 'SP500' = raw.indexGroup === 'SP500' ? 'SP500' : 'NDX'
      const dailyLimitCny = clamp(raw.dailyLimitCny, 0, 10_000_000, 0)
      const enabled = raw.enabled !== false
      offExchangeQuotas.push({ id, name, ...(code ? { code } : {}), indexGroup, dailyLimitCny, enabled })
      if (offExchangeQuotas.length >= 30) break
    }
  } else {
    for (const item of DEFAULT_QDII_OFF_EXCHANGE_QUOTAS) offExchangeQuotas.push({ ...item })
  }

  return {
    buyMaxPct,
    cautionMaxPct,
    alertMinPct,
    minTurnoverWan,
    switchSpreadMinPct,
    targetOverseasPct,
    ndxShareOfOverseasPct,
    customWatchlist,
    offExchangeQuotas,
  }
}

/** 根据基金名称自动推断默认归类（供自定义代码添加时提示） */
export function inferQdiiGroupFromName(name: string): QdiiIndexGroup {
  if (/纳斯达克|纳指|NDX/i.test(name)) return 'NDX'
  if (/标普\s?500|S&P\s?500|标普ETF/i.test(name)) return 'SP500'
  return 'CUSTOM'
}

// ── 实时行情与期货输入契约 ────────────────────────────────────────────────────

export interface UsFuturesQuote {
  symbol: 'NQ' | 'ES'
  label: string
  price: number | null
  prevSettle: number | null
  /** 相对昨结涨跌幅（小数，如 0.0068 表示 +0.68%） */
  changePct: number | null
  /** 期货当前交易日 YYYY-MM-DD */
  tradingDate: string | null
  /** 对应美股现货最新收盘交易日 YYYY-MM-DD（用于防止重复叠加已入账的前夜涨跌） */
  spotTradingDate: string | null
  updatedAt: string | null
  source: 'SINA' | 'SIMULATED' | 'UNAVAILABLE'
  error?: string
}

export interface QdiiEtfQuoteRaw {
  symbol: string
  name: string
  indexGroup: QdiiIndexGroup
  isDefault: boolean
  price: number | null
  prevClose: number | null
  changePct: number | null
  iopv: number | null
  reportedPremiumRate: number | null
  latestNav: number | null
  latestNavDate: string | null
  turnoverWan: number | null
  marketCapYi: number | null
  tradingDate: string | null
  exchangeTime: string | null
  suspended: boolean
  source: 'TENCENT' | 'SIMULATED' | 'UNAVAILABLE'
  error?: string
}

export interface QdiiPremiumRawSnapshot {
  fetchedAt: string
  simulated: boolean
  futures: {
    nq: UsFuturesQuote
    es: UsFuturesQuote
  }
  etfs: QdiiEtfQuoteRaw[]
}

// ── 持仓输入契约 ─────────────────────────────────────────────────────────────

export interface QdiiHoldingInput {
  assetId: string
  symbol: string
  name: string
  cls: string
  currency: string
  valueCny: number
  quantity: number
  costCny?: number
  unrealizedPct?: number | null
}

// ── 计算结果类型 ─────────────────────────────────────────────────────────────

export type QdiiPremiumZone =
  | 'DISCOUNT'
  | 'FAIR'
  | 'CAUTION'
  | 'HIGH'
  | 'DANGER'
  | 'SUSPENDED'
  | 'UNAVAILABLE'

export interface QdiiEtfComputedRow extends QdiiEtfQuoteRaw {
  /** 交易所 IOPV 溢价率（小数，0.15 = +15%） */
  iopvPremiumRate: number | null
  /** 是否对 IOPV 叠加了实时美股期指变动 */
  futuresApplied: boolean
  /** 期货涨跌幅（仅当适用时） */
  futuresChangePct: number | null
  /** 期货修正后的估算公允净值 */
  estimatedFairNav: number | null
  /** 期货修正后的实时溢价率（未叠加时与 IOPV 溢价率一致） */
  realtimePremiumRate: number | null
  /** 排序与纪律判断采用的生效溢价率 */
  effectivePremiumRate: number | null
  /** 相对同指数高流动性最优 ETF 的溢价差（>=0 表示更贵） */
  spreadVsBestLiquid: number | null
  /** 是否满足最低流动性门槛且未停牌 */
  liquid: boolean
  zone: QdiiPremiumZone
  zoneLabel: string
  /** 当前账本是否持有 */
  held: boolean
  heldAssetId: string | null
  heldValueCny: number
}

export interface QdiiIndexSummary {
  group: 'NDX' | 'SP500'
  label: string
  futures: UsFuturesQuote
  futuresApplied: boolean
  totalCount: number
  liquidCount: number
  bestLiquid: QdiiEtfComputedRow | null
  liquidityFallback: boolean
  minPremiumRate: number | null
  maxPremiumRate: number | null
  avgPremiumRate: number | null
  spreadRate: number | null
  bestZone: QdiiPremiumZone
  bestZoneLabel: string
  /** 联动市场温度（如有）后的客观状态解读 */
  combinedVerdict: string
}

export interface QdiiSwitchOpportunity {
  group: 'NDX' | 'SP500'
  groupLabel: string
  heldAssetId: string
  heldSymbol: string
  heldName: string
  heldValueCny: number
  heldPremiumRate: number
  targetSymbol: string
  targetName: string
  targetPremiumRate: number
  targetTurnoverWan: number | null
  spreadRate: number
  /** 按当前持仓市值折算的理论溢价价差（未扣手续费） */
  estimatedSpreadGainCny: number
}

/**
 * 判断美股期指涨跌是否属于尚未计入交易所 IOPV 的“纯增量”：
 * - 当现货最新收盘日存在时，仅当期货交易日严格晚于现货收盘日才叠加，防止重复计入隔夜涨跌；
 * - 现货日期缺失时，仅当期货交易日与 A 股 ETF 交易日一致才谨慎叠加。
 */
export function shouldApplyFuturesToIopv(
  futures: UsFuturesQuote | null | undefined,
  etfTradingDate: string | null,
): boolean {
  if (!futures || futures.changePct == null || !Number.isFinite(futures.changePct)) return false
  if (futures.source === 'UNAVAILABLE') return false
  if (futures.tradingDate && futures.spotTradingDate) {
    return futures.tradingDate > futures.spotTradingDate
  }
  if (futures.tradingDate && etfTradingDate) {
    return futures.tradingDate >= etfTradingDate
  }
  return false
}

export function classifyPremiumZone(
  premiumRate: number | null,
  suspended: boolean,
  config: QdiiPremiumConfig = DEFAULT_QDII_CONFIG,
): { zone: QdiiPremiumZone; label: string } {
  if (suspended) return { zone: 'SUSPENDED', label: '临停/停牌' }
  if (premiumRate == null || !Number.isFinite(premiumRate)) return { zone: 'UNAVAILABLE', label: '待更新' }
  const pct = premiumRate * 100
  if (pct < 0) return { zone: 'DISCOUNT', label: '折价机会' }
  if (pct <= config.buyMaxPct) return { zone: 'FAIR', label: '合理可买' }
  if (pct <= config.cautionMaxPct) return { zone: 'CAUTION', label: '偏高谨慎' }
  if (pct < config.alertMinPct) return { zone: 'HIGH', label: '高溢价' }
  return { zone: 'DANGER', label: '溢价警戒' }
}

export function computeQdiiEtfRows(
  raw: QdiiPremiumRawSnapshot,
  holdings: QdiiHoldingInput[],
  config: QdiiPremiumConfig = DEFAULT_QDII_CONFIG,
): QdiiEtfComputedRow[] {
  const heldBySymbol = new Map<string, { assetId: string; valueCny: number }>()
  for (const h of holdings) {
    if (h.valueCny <= 0) continue
    const sym = h.symbol.trim().toUpperCase()
    const existing = heldBySymbol.get(sym)
    if (existing) {
      existing.valueCny += h.valueCny
    } else {
      heldBySymbol.set(sym, { assetId: h.assetId, valueCny: h.valueCny })
    }
  }

  const prelim: QdiiEtfComputedRow[] = raw.etfs.map((etf) => {
    const iopvPremiumRate =
      etf.price != null && etf.iopv != null && etf.iopv > 0
        ? etf.price / etf.iopv - 1
        : etf.reportedPremiumRate

    const futures = etf.indexGroup === 'NDX' ? raw.futures.nq : etf.indexGroup === 'SP500' ? raw.futures.es : null
    const futuresApplied =
      !etf.suspended &&
      etf.price != null &&
      etf.iopv != null &&
      etf.iopv > 0 &&
      shouldApplyFuturesToIopv(futures, etf.tradingDate)

    const futuresChangePct = futuresApplied && futures?.changePct != null ? futures.changePct : null
    const estimatedFairNav =
      futuresApplied && etf.iopv != null && futuresChangePct != null
        ? Math.round(etf.iopv * (1 + futuresChangePct) * 10000) / 10000
        : etf.iopv
    const realtimePremiumRate =
      futuresApplied && etf.price != null && estimatedFairNav != null && estimatedFairNav > 0
        ? etf.price / estimatedFairNav - 1
        : iopvPremiumRate

    const effectivePremiumRate = realtimePremiumRate ?? iopvPremiumRate
    const liquid =
      !etf.suspended &&
      effectivePremiumRate != null &&
      (etf.turnoverWan != null ? etf.turnoverWan >= config.minTurnoverWan : false)

    const { zone, label: zoneLabel } = classifyPremiumZone(effectivePremiumRate, etf.suspended, config)
    const heldInfo = heldBySymbol.get(etf.symbol.trim().toUpperCase())

    return {
      ...etf,
      iopvPremiumRate,
      futuresApplied,
      futuresChangePct,
      estimatedFairNav,
      realtimePremiumRate,
      effectivePremiumRate,
      spreadVsBestLiquid: null,
      liquid,
      zone,
      zoneLabel,
      held: heldInfo != null,
      heldAssetId: heldInfo?.assetId ?? null,
      heldValueCny: heldInfo?.valueCny ?? 0,
    }
  })

  // 计算同指数最优高流动性基准，并回填每只 ETF 相对最优的溢价差
  for (const group of ['NDX', 'SP500'] as const) {
    const groupRows = prelim.filter((r) => r.indexGroup === group && !r.suspended && r.effectivePremiumRate != null)
    const liquidRows = groupRows.filter((r) => r.liquid)
    const pool = liquidRows.length > 0 ? liquidRows : groupRows
    if (pool.length === 0) continue
    const best = pool.reduce((min, cur) =>
      (cur.effectivePremiumRate as number) < (min.effectivePremiumRate as number) ? cur : min,
    )
    const bestRate = best.effectivePremiumRate as number
    for (const row of groupRows) {
      row.spreadVsBestLiquid = (row.effectivePremiumRate as number) - bestRate
    }
  }

  return prelim.sort((a, b) => {
    if (a.effectivePremiumRate == null && b.effectivePremiumRate == null) return a.symbol.localeCompare(b.symbol)
    if (a.effectivePremiumRate == null) return 1
    if (b.effectivePremiumRate == null) return -1
    if (a.suspended !== b.suspended) return a.suspended ? 1 : -1
    return a.effectivePremiumRate - b.effectivePremiumRate
  })
}

export function buildQdiiIndexSummaries(
  rows: QdiiEtfComputedRow[],
  raw: QdiiPremiumRawSnapshot,
  config: QdiiPremiumConfig = DEFAULT_QDII_CONFIG,
  usMarketTemperature?: number | null,
): QdiiIndexSummary[] {
  return (['NDX', 'SP500'] as const).map((group) => {
    const groupRows = rows.filter((r) => r.indexGroup === group)
    const activeRows = groupRows.filter((r) => !r.suspended && r.effectivePremiumRate != null)
    const liquidRows = activeRows.filter((r) => r.liquid)
    const pool = liquidRows.length > 0 ? liquidRows : activeRows
    const liquidityFallback = liquidRows.length === 0 && activeRows.length > 0

    const bestLiquid =
      pool.length > 0
        ? pool.reduce((min, cur) =>
            (cur.effectivePremiumRate as number) < (min.effectivePremiumRate as number) ? cur : min,
          )
        : null

    const rates = activeRows.map((r) => r.effectivePremiumRate as number)
    const minPremiumRate = rates.length > 0 ? Math.min(...rates) : null
    const maxPremiumRate = rates.length > 0 ? Math.max(...rates) : null
    const avgPremiumRate = rates.length > 0 ? rates.reduce((s, x) => s + x, 0) / rates.length : null
    const spreadRate = minPremiumRate != null && maxPremiumRate != null ? maxPremiumRate - minPremiumRate : null

    const bestZone = bestLiquid?.zone ?? 'UNAVAILABLE'
    const bestZoneLabel = bestLiquid?.zoneLabel ?? '待更新'
    const futures = group === 'NDX' ? raw.futures.nq : raw.futures.es
    const futuresApplied = groupRows.some((r) => r.futuresApplied)

    let combinedVerdict = '等待溢价行情更新'
    if (bestLiquid && bestLiquid.effectivePremiumRate != null) {
      const pct = bestLiquid.effectivePremiumRate * 100
      const tempCold = usMarketTemperature != null && usMarketTemperature < 35
      const tempHot = usMarketTemperature != null && usMarketTemperature >= 65
      if (pct < 0) {
        combinedVerdict = tempCold ? '市场偏冷且场内折价，优质买入窗口' : '场内出现折价，优于场外零溢价通道'
      } else if (pct <= config.buyMaxPct) {
        combinedVerdict = tempHot ? '场内溢价合理，但美股温度偏热需控节奏' : '场内溢价合理，可直接优选低溢价标的'
      } else if (pct <= config.cautionMaxPct) {
        combinedVerdict = '场内溢价偏高，建议小额分批或先用场外限额'
      } else if (pct < config.alertMinPct) {
        combinedVerdict = tempCold ? '指数偏冷但场内贵，优先场外限额收集筹码' : '场内溢价高企，不建议一次性场内追买'
      } else {
        combinedVerdict = tempCold ? '标的偏冷但通道过贵，暂停场内追高' : '全线触发溢价警戒，暂停场内买入防杀溢价'
      }
    }

    return {
      group,
      label: QDII_GROUP_LABEL[group],
      futures,
      futuresApplied,
      totalCount: groupRows.length,
      liquidCount: liquidRows.length,
      bestLiquid,
      liquidityFallback,
      minPremiumRate,
      maxPremiumRate,
      avgPremiumRate,
      spreadRate,
      bestZone,
      bestZoneLabel,
      combinedVerdict,
    }
  })
}

export function detectQdiiSwitchOpportunities(
  rows: QdiiEtfComputedRow[],
  summaries: QdiiIndexSummary[],
  config: QdiiPremiumConfig = DEFAULT_QDII_CONFIG,
): QdiiSwitchOpportunity[] {
  const summaryByGroup = new Map(summaries.map((s) => [s.group, s]))
  const threshold = config.switchSpreadMinPct / 100
  const out: QdiiSwitchOpportunity[] = []

  for (const row of rows) {
    if (!row.held || !row.heldAssetId || row.heldValueCny <= 0) continue
    if (row.indexGroup !== 'NDX' && row.indexGroup !== 'SP500') continue
    if (row.suspended || row.effectivePremiumRate == null) continue
    const summary = summaryByGroup.get(row.indexGroup)
    const target = summary?.bestLiquid
    if (!target || target.symbol === row.symbol || target.effectivePremiumRate == null) continue
    const spreadRate = row.effectivePremiumRate - target.effectivePremiumRate
    if (spreadRate < threshold) continue

    out.push({
      group: row.indexGroup,
      groupLabel: QDII_GROUP_LABEL[row.indexGroup],
      heldAssetId: row.heldAssetId,
      heldSymbol: row.symbol,
      heldName: row.name,
      heldValueCny: row.heldValueCny,
      heldPremiumRate: row.effectivePremiumRate,
      targetSymbol: target.symbol,
      targetName: target.name,
      targetPremiumRate: target.effectivePremiumRate,
      targetTurnoverWan: target.turnoverWan,
      spreadRate,
      estimatedSpreadGainCny: Math.round(row.heldValueCny * spreadRate),
    })
  }

  return out.sort((a, b) => b.spreadRate - a.spreadRate)
}

// ── 海外宽基仓位缺口与「场内溢价 vs 场外限额」建仓试算 ──────────────────────────

const OVERSEAS_EQUITY_PATTERN = /纳斯达克|纳指|标普|SP500|NDX|QQQ|SPY|VOO|IVV|QDII|美股|美国50|道琼斯/i
const HK_ONLY_PATTERN = /恒生|港股|中概|恒科/i

export function isOverseasBroadHolding(h: QdiiHoldingInput): 'ON_EXCHANGE_QDII' | 'OFF_EXCHANGE_QDII' | 'DIRECT_US' | null {
  if (h.cls === 'CASH' || h.cls === 'REAL_ESTATE' || h.cls === 'GOLD' || h.cls === 'HUAWEI_STOCK') return null
  const sym = h.symbol.trim().toUpperCase()
  if (/^US[A-Z]/.test(sym) || h.currency === 'USD') return 'DIRECT_US'
  if (DEFAULT_QDII_SYMBOL_SET.has(sym)) return 'ON_EXCHANGE_QDII'
  if (HK_ONLY_PATTERN.test(h.name) && !/纳斯达克|纳指|标普|美股/i.test(h.name)) return null
  if (OVERSEAS_EQUITY_PATTERN.test(h.name) || OVERSEAS_EQUITY_PATTERN.test(sym)) {
    return h.cls === 'ETF' ? 'ON_EXCHANGE_QDII' : 'OFF_EXCHANGE_QDII'
  }
  return null
}

export interface OverseasExposureSnapshot {
  investableTotalCny: number
  cashTotalCny: number
  onExchangeQdiiCny: number
  offExchangeQdiiCny: number
  directUsCny: number
  totalOverseasCny: number
  currentOverseasPct: number // 0..100
  targetOverseasPct: number // 0..100
  targetOverseasCny: number
  gapCny: number
}

export function computeOverseasExposure(
  holdings: QdiiHoldingInput[],
  config: QdiiPremiumConfig = DEFAULT_QDII_CONFIG,
): OverseasExposureSnapshot {
  let investableTotalCny = 0
  let cashTotalCny = 0
  let onExchangeQdiiCny = 0
  let offExchangeQdiiCny = 0
  let directUsCny = 0

  for (const h of holdings) {
    if (h.valueCny <= 0 || h.cls === 'REAL_ESTATE' || h.cls === 'HUAWEI_STOCK') continue
    investableTotalCny += h.valueCny
    if (h.cls === 'CASH') {
      cashTotalCny += h.valueCny
      continue
    }
    const kind = isOverseasBroadHolding(h)
    if (kind === 'ON_EXCHANGE_QDII') onExchangeQdiiCny += h.valueCny
    else if (kind === 'OFF_EXCHANGE_QDII') offExchangeQdiiCny += h.valueCny
    else if (kind === 'DIRECT_US') directUsCny += h.valueCny
  }

  const totalOverseasCny = onExchangeQdiiCny + offExchangeQdiiCny + directUsCny
  const currentOverseasPct = investableTotalCny > 0 ? (totalOverseasCny / investableTotalCny) * 100 : 0
  const targetOverseasCny = investableTotalCny * (config.targetOverseasPct / 100)
  const gapCny = Math.max(0, Math.round(targetOverseasCny - totalOverseasCny))

  return {
    investableTotalCny,
    cashTotalCny,
    onExchangeQdiiCny,
    offExchangeQdiiCny,
    directUsCny,
    totalOverseasCny,
    currentOverseasPct,
    targetOverseasPct: config.targetOverseasPct,
    targetOverseasCny,
    gapCny,
  }
}

export interface QdiiDeploymentComparison {
  deployCny: number
  scope: 'ALL' | 'NDX' | 'SP500'
  offExchangeDailyLimitCny: number
  offExchangeTradingDays: number | null
  offExchangeMonths: number | null
  offExchangeOneMonthCny: number
  onExchangeReferenceLabel: string
  onExchangePremiumRate: number | null
  /** 立即按场内买入时，包含在投入金额中的溢价成本（折价时为负值，代表折价让利） */
  onExchangePremiumCostCny: number | null
  /** 立即按场内买入实际买到的底层净值金额 */
  onExchangeIntrinsicValueCny: number | null
  /** 混合方案：先走 1 个月场外限额，其余待溢价回落或分批买场内可省下的溢价成本 */
  hybridOneMonthSavedCny: number | null
}

const TRADING_DAYS_PER_MONTH = 21

export function simulateQdiiDeployment(
  deployCny: number,
  scope: 'ALL' | 'NDX' | 'SP500',
  summaries: QdiiIndexSummary[],
  config: QdiiPremiumConfig = DEFAULT_QDII_CONFIG,
): QdiiDeploymentComparison {
  const safeDeploy = Number.isFinite(deployCny) && deployCny > 0 ? deployCny : 0
  const enabledQuotas = config.offExchangeQuotas.filter(
    (q) => q.enabled && q.dailyLimitCny > 0 && (scope === 'ALL' || q.indexGroup === scope),
  )
  const offExchangeDailyLimitCny = enabledQuotas.reduce((s, q) => s + q.dailyLimitCny, 0)
  const offExchangeTradingDays =
    safeDeploy > 0 && offExchangeDailyLimitCny > 0 ? Math.ceil(safeDeploy / offExchangeDailyLimitCny) : null
  const offExchangeMonths =
    offExchangeTradingDays != null ? Math.round((offExchangeTradingDays / TRADING_DAYS_PER_MONTH) * 10) / 10 : null
  const offExchangeOneMonthCny = Math.min(safeDeploy, offExchangeDailyLimitCny * TRADING_DAYS_PER_MONTH)

  const ndxSummary = summaries.find((s) => s.group === 'NDX')
  const spSummary = summaries.find((s) => s.group === 'SP500')
  const ndxRate = ndxSummary?.bestLiquid?.effectivePremiumRate ?? null
  const spRate = spSummary?.bestLiquid?.effectivePremiumRate ?? null

  let onExchangePremiumRate: number | null = null
  let onExchangeReferenceLabel = '暂无可用场内标的'

  if (scope === 'NDX') {
    onExchangePremiumRate = ndxRate
    onExchangeReferenceLabel = ndxSummary?.bestLiquid
      ? `${ndxSummary.bestLiquid.symbol} ${ndxSummary.bestLiquid.name}`
      : '暂无纳指 ETF'
  } else if (scope === 'SP500') {
    onExchangePremiumRate = spRate
    onExchangeReferenceLabel = spSummary?.bestLiquid
      ? `${spSummary.bestLiquid.symbol} ${spSummary.bestLiquid.name}`
      : '暂无标普 ETF'
  } else {
    const wNdx = config.ndxShareOfOverseasPct / 100
    const wSp = 1 - wNdx
    if (ndxRate != null && spRate != null) {
      onExchangePremiumRate = ndxRate * wNdx + spRate * wSp
      onExchangeReferenceLabel = `纳指 ${config.ndxShareOfOverseasPct}% + 标普 ${100 - config.ndxShareOfOverseasPct}% 最低溢价加权`
    } else if (ndxRate != null) {
      onExchangePremiumRate = ndxRate
      onExchangeReferenceLabel = ndxSummary?.bestLiquid ? `${ndxSummary.bestLiquid.symbol} ${ndxSummary.bestLiquid.name}` : '纳指最低溢价'
    } else if (spRate != null) {
      onExchangePremiumRate = spRate
      onExchangeReferenceLabel = spSummary?.bestLiquid ? `${spSummary.bestLiquid.symbol} ${spSummary.bestLiquid.name}` : '标普最低溢价'
    }
  }

  let onExchangeIntrinsicValueCny: number | null = null
  let onExchangePremiumCostCny: number | null = null
  let hybridOneMonthSavedCny: number | null = null

  if (safeDeploy > 0 && onExchangePremiumRate != null && 1 + onExchangePremiumRate > 0) {
    const intrinsic = safeDeploy / (1 + onExchangePremiumRate)
    onExchangeIntrinsicValueCny = Math.round(intrinsic)
    onExchangePremiumCostCny = Math.round(safeDeploy - intrinsic)
    if (offExchangeOneMonthCny > 0 && onExchangePremiumRate > 0) {
      const saved = offExchangeOneMonthCny - offExchangeOneMonthCny / (1 + onExchangePremiumRate)
      hybridOneMonthSavedCny = Math.round(saved)
    }
  }

  return {
    deployCny: safeDeploy,
    scope,
    offExchangeDailyLimitCny,
    offExchangeTradingDays,
    offExchangeMonths,
    offExchangeOneMonthCny,
    onExchangeReferenceLabel,
    onExchangePremiumRate,
    onExchangePremiumCostCny,
    onExchangeIntrinsicValueCny,
    hybridOneMonthSavedCny,
  }
}

// ── 近 1 年历史溢价率序列与百分位（跨时区 T-1 净值对齐） ───────────────────────

export interface HistoricalPriceBar {
  date: string // YYYY-MM-DD
  close: number
}

export interface HistoricalNavPoint {
  date: string // YYYY-MM-DD
  nav: number
}

export interface QdiiTradeMarker {
  date: string
  type: 'BUY' | 'SELL'
  amountCny: number
}

export interface HistoricalPremiumPoint {
  date: string
  close: number
  refNav: number
  refNavDate: string
  /** 小数，如 0.125 = +12.5% */
  premiumRate: number
  /** 百分比数值（供图表直接绘制，如 12.5） */
  premiumPct: number
  buyAmountCny: number
  sellAmountCny: number
}

export interface HistoricalPremiumStats {
  sampleCount: number
  minRate: number | null
  p25Rate: number | null
  medianRate: number | null
  p75Rate: number | null
  maxRate: number | null
  /** 当前溢价率在近 1 年历史中的分位（0..1，越高说明历史越贵） */
  currentPercentile: number | null
  alignmentNote: string
}

export interface QdiiHistoricalPremiumResult {
  symbol: string
  points: HistoricalPremiumPoint[]
  stats: HistoricalPremiumStats
}

function quantile(sorted: number[], q: number): number | null {
  if (sorted.length === 0) return null
  const pos = (sorted.length - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  if (lo === hi) return sorted[lo]
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo)
}

function dayDiff(dateA: string, dateB: string): number {
  const a = Date.parse(`${dateA}T00:00:00Z`)
  const b = Date.parse(`${dateB}T00:00:00Z`)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 999
  return Math.round((a - b) / 86_400_000)
}

/**
 * 合并场内不复权收盘价与官方单位净值，计算历史溢价率曲线与统计分位。
 * 美股跨时区 QDII（isUsCrossTimezone=true）：A 股 T 日收盘时美股 T 日尚未开盘，
 * 因此以严格早于 T 的最近一期官方净值（T-1 及以前、7 个自然日内）为基准，避免前视偏差。
 */
export function computeHistoricalPremiumSeries(
  symbol: string,
  etfBars: HistoricalPriceBar[],
  navPoints: HistoricalNavPoint[],
  options?: {
    isUsCrossTimezone?: boolean
    currentPremiumRate?: number | null
    trades?: QdiiTradeMarker[]
    maxPoints?: number
  },
): QdiiHistoricalPremiumResult {
  const isUs = options?.isUsCrossTimezone ?? true
  const maxPoints = options?.maxPoints ?? 250
  const alignmentNote = isUs ? '不复权收盘价 ÷ 美股前夜官方净值(T-1)' : '不复权收盘价 ÷ 同日官方净值'

  const sortedBars = [...etfBars]
    .filter((b) => /^\d{4}-\d{2}-\d{2}$/.test(b.date) && Number.isFinite(b.close) && b.close > 0)
    .sort((a, b) => a.date.localeCompare(b.date))
  const sortedNavs = [...navPoints]
    .filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n.date) && Number.isFinite(n.nav) && n.nav > 0)
    .sort((a, b) => a.date.localeCompare(b.date))

  const tradeByDate = new Map<string, { buy: number; sell: number }>()
  for (const t of options?.trades ?? []) {
    const cur = tradeByDate.get(t.date) ?? { buy: 0, sell: 0 }
    if (t.type === 'BUY') cur.buy += t.amountCny
    else cur.sell += t.amountCny
    tradeByDate.set(t.date, cur)
  }

  const allPoints: HistoricalPremiumPoint[] = []
  let navIdx = 0

  for (const bar of sortedBars) {
    if (isUs) {
      while (navIdx + 1 < sortedNavs.length && sortedNavs[navIdx + 1].date < bar.date) navIdx++
    } else {
      while (navIdx + 1 < sortedNavs.length && sortedNavs[navIdx + 1].date <= bar.date) navIdx++
    }

    const ref = sortedNavs[navIdx]
    if (!ref) continue
    if (isUs && !(ref.date < bar.date)) continue
    if (!isUs && ref.date > bar.date) continue

    const gapDays = dayDiff(bar.date, ref.date)
    const maxGap = isUs ? 10 : 5
    if (gapDays < 0 || gapDays > maxGap) continue

    const premiumRate = bar.close / ref.nav - 1
    // 剔除拆分/并股除权日净值与收盘价错位 1 日导致的极端异常值（>80% 或 <-50%）
    if (!Number.isFinite(premiumRate) || premiumRate > 0.8 || premiumRate < -0.5) continue

    const tr = tradeByDate.get(bar.date)
    allPoints.push({
      date: bar.date,
      close: bar.close,
      refNav: ref.nav,
      refNavDate: ref.date,
      premiumRate,
      premiumPct: Math.round(premiumRate * 10000) / 100,
      buyAmountCny: tr?.buy ?? 0,
      sellAmountCny: tr?.sell ?? 0,
    })
  }

  const points = maxPoints > 0 && allPoints.length > maxPoints ? allPoints.slice(-maxPoints) : allPoints
  const sortedRates = points.map((p) => p.premiumRate).sort((a, b) => a - b)

  let currentPercentile: number | null = null
  const refRate = options?.currentPremiumRate ?? (points.length > 0 ? points[points.length - 1].premiumRate : null)
  if (refRate != null && Number.isFinite(refRate) && sortedRates.length > 0) {
    const belowOrEqual = sortedRates.filter((r) => r <= refRate + 1e-9).length
    currentPercentile = Math.round((belowOrEqual / sortedRates.length) * 1000) / 1000
  }

  return {
    symbol,
    points,
    stats: {
      sampleCount: points.length,
      minRate: sortedRates.length > 0 ? sortedRates[0] : null,
      p25Rate: quantile(sortedRates, 0.25),
      medianRate: quantile(sortedRates, 0.5),
      p75Rate: quantile(sortedRates, 0.75),
      maxRate: sortedRates.length > 0 ? sortedRates[sortedRates.length - 1] : null,
      currentPercentile,
      alignmentNote,
    },
  }
}
