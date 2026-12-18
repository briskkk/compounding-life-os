// 基金盘中估值编排：持仓画像 + 个股/指数实时行情 → 内部估值（不经过 index.ts，避免循环依赖）
import { estimateFund, estimateLinkedFund, estimateMinuteSeries, type InternalEstimate } from '@/lib/engine/fund-estimate'
import { calibrationSamplesForConfidence, calibratedConfidencePct, summarizeCalibration } from '@/lib/engine/fund-calibrate'
import { fundProfile, latestNav, fetchNavSeries, cnDayKey } from './fund-holdings'
import { parseTencentDate, tencentProvider, tencentQuoteMany } from './tencent'
import { sinaProvider } from './sina'
import { intradaySeries, tencentMinuteSeries, type IntradayPoint } from './intraday'
import { parseSymbol, toTencentCode } from './symbols'
import { bestFitIndex, closesToReturns } from '@/lib/engine/benchmark'
import { CANDIDATE_INDICES, indexHistory, INDEX_SYMBOL } from './index-candidates'
import { QDII_INDEX_MAP } from '@/lib/engine/fund-order'
import {
  INDEX_PROXY_CONFIDENCE_CAP,
  INDEX_PROXY_WEIGHT_PCT,
  pickConsistentProxyChange,
  resolveIndexProxy,
} from '@/lib/engine/index-proxy'
import { fundShortName } from './fund-holdings'
import { prisma } from '@/lib/db'

/** 内部模型估值的置信度下限（%）：低于此值视为不可靠，不产出盘中估值 */
export const CONFIDENCE_FLOOR = 50

export interface DatedStockChange {
  changePct: number
  tradingDate: string | null
  suspended?: boolean
}

/** 重仓主体是否为美股（用于隔离 A 股残差指数并启用海外宽基指数代理）。 */
export function isUsDominatedHoldings(holdings: { code: string; weightPct: number }[]): boolean {
  const total = holdings.reduce((sum, h) => sum + h.weightPct, 0)
  if (total <= 0) return false
  const usWeight = holdings
    .filter((h) => parseSymbol(h.code, 'EXCHANGE').market === 'US')
    .reduce((sum, h) => sum + h.weightPct, 0)
  return usWeight / total >= 0.5
}

/**
 * 校验基金底层行情日期，避免把休市或已计入上期净值的旧涨跌当成今日变动：
 * - A 股 / 港股 / 指数：必须等于当日且晚于上期净值日；
 * - 美股（含海外代理 ETF）：必须晚于上期净值日且不晚于当日（防止把已入账的前夜涨跌重复计入）。
 */
export function isUnderlyingQuoteFresh(
  code: string,
  quoteTradingDate: string | null | undefined,
  prevNavDay: string,
  today: string,
): boolean {
  if (!quoteTradingDate) return false
  const market = /^s[hz]\d{6}$/.test(code) ? 'INDEX' : parseSymbol(code, 'EXCHANGE').market
  if (market === 'US') return quoteTradingDate > prevNavDay && quoteTradingDate <= today
  return quoteTradingDate === today && quoteTradingDate > prevNavDay
}

async function stockChangeWithDate(code: string): Promise<DatedStockChange | null> {
  for (const p of [tencentProvider, sinaProvider]) {
    try {
      const q = await p.quote(code)
      return { changePct: q.changePct * 100, tradingDate: q.tradingDate ?? null, ...(q.suspended ? { suspended: true } : {}) }
    } catch {
      /* 下一源 */
    }
  }
  return null
}

export async function stockChangePct(code: string): Promise<number | null> {
  return (await stockChangeWithDate(code))?.changePct ?? null
}

/** 批量个股涨跌幅（附交易所日期）：一次腾讯请求（40/批），缺口新浪逐个补齐 */
async function stockChangesBatchDated(codes: string[]): Promise<Map<string, DatedStockChange>> {
  const mapping = new Map<string, string>() // 腾讯代码（小写）→ 原始代码
  for (const code of codes) {
    // 指数等原始腾讯代码直接使用
    if (/^s[hz]\d{6}$/.test(code)) {
      mapping.set(code, code)
      continue
    }
    const t = toTencentCode(parseSymbol(code))
    if (t) mapping.set(t.toLowerCase(), code)
  }
  const out = new Map<string, DatedStockChange>()
  try {
    const quotes = await tencentQuoteMany([...mapping.keys()])
    for (const [t, orig] of mapping) {
      const q = quotes.get(t)
      if (q) out.set(orig, { changePct: q.changePct * 100, tradingDate: parseTencentDate(q.exchangeTime), ...(q.suspended ? { suspended: true } : {}) })
    }
  } catch {
    /* 批量失败 → 新浪逐个补 */
  }
  for (const orig of mapping.values()) {
    if (!out.has(orig)) {
      const change = orig === INDEX_SYMBOL
        ? await (async () => {
          try {
            const q = await sinaProvider.quote(orig)
            return { changePct: q.changePct * 100, tradingDate: q.tradingDate ?? null }
          } catch {
            return null
          }
        })()
        : await stockChangeWithDate(orig)
      if (change != null) out.set(orig, change)
    }
  }
  return out
}

/** 批量个股涨跌幅：一次腾讯请求（40/批），缺口新浪逐个补齐 */
export async function stockChangesBatch(codes: string[]): Promise<Map<string, number>> {
  const dated = await stockChangesBatchDated(codes)
  return new Map([...dated].map(([code, item]) => [code, item.changePct]))
}

export interface FundEstimateResult {
  estimate: InternalEstimate
  prevNav: number
  prevNavDate: Date
  reportDate: string
  /** 底层最新有效行情的交易日（YYYY-MM-DD），防止跨市场休市时错标到今日 */
  tradingDate?: string
}

const estimateCache = new Map<string, { at: number; result: FundEstimateResult }>()
const ESTIMATE_TTL = 60_000 // 60s（与采集节奏一致）

// 残差代理指数：按基金净值历史与候选指数相关性自动选择（24h 缓存）
const residualIndexCache = new Map<string, { at: number; beforeDay: string; code: string }>()
const RESIDUAL_TTL = 24 * 3600_000

export async function residualIndexFor(symbol: string, beforeDay = cnDayKey(new Date())): Promise<string> {
  const cached = residualIndexCache.get(symbol)
  if (cached?.beforeDay === beforeDay && Date.now() - cached.at < RESIDUAL_TTL) return cached.code
  let code = INDEX_SYMBOL
  try {
    const navSeries = await fetchNavSeries(symbol)
    const navReturns = navSeries
      .map((p) => ({ date: cnDayKey(new Date(p.x)), ret: (p.equityReturn ?? 0) / 100 }))
      .filter((point) => point.date < beforeDay)
      .slice(-61)
    const indexReturnsByCode = new Map<string, { date: string; ret: number }[]>()
    await Promise.all(
      CANDIDATE_INDICES.map(async (c) => {
        try {
          indexReturnsByCode.set(c.code, closesToReturns(await indexHistory(c.code, 120)))
        } catch {
          /* 跳过取不到的指数 */
        }
      }),
    )
    const fit = bestFitIndex(navReturns, indexReturnsByCode)
    if (fit) code = fit.code
  } catch {
    /* 回落默认指数 */
  }
  residualIndexCache.set(symbol, { at: Date.now(), beforeDay, code })
  return code
}

/** 计算基金内部估值（60s 缓存）；置信度经历史校准误差衰减修正 */
export async function fundEstimate(symbol: string): Promise<FundEstimateResult | null> {
  const cached = estimateCache.get(symbol)
  if (cached && Date.now() - cached.at < ESTIMATE_TTL) return cached.result
  const today = cnDayKey(new Date())
  try {
    const [profile, nav] = await Promise.all([fundProfile(symbol), latestNav(symbol)])
    const prevNavDay = cnDayKey(nav.date)

    let estimate: InternalEstimate | null = null
    let estimateTradingDate: string | undefined

    // 联接基金：目标 ETF 驱动（单目标高置信）；目标 ETF 停牌未成交时不采纳假 0%，允许回落后续分支
    if (profile.etfCode) {
      const etfQuote = await stockChangeWithDate(profile.etfCode)
      if (!etfQuote?.suspended) {
        const fresh = etfQuote != null && isUnderlyingQuoteFresh(profile.etfCode, etfQuote.tradingDate, prevNavDay, today)
        if (fresh) estimateTradingDate = etfQuote.tradingDate ?? undefined
        estimate = estimateLinkedFund({
          etfCode: profile.etfCode,
          etfName: profile.etfName ?? profile.etfCode,
          etfChangePct: fresh ? etfQuote.changePct : null,
          weightPct: profile.equityRatioPct,
          prevNav: nav.nav,
        })
      }
    }

    // QDII 指数型：海外指数驱动（重仓美股代码盘中无新鲜行情）
    if (estimate == null) {
      const qdii = QDII_INDEX_MAP[symbol]
      if (qdii) {
        const indexQuote = await stockChangeWithDate(qdii.index)
        const fresh = indexQuote != null && isUnderlyingQuoteFresh(qdii.index, indexQuote.tradingDate, prevNavDay, today)
        if (fresh) estimateTradingDate = indexQuote.tradingDate ?? undefined
        estimate = estimateLinkedFund({
          etfCode: qdii.index,
          etfName: qdii.name,
          etfChangePct: fresh ? indexQuote.changePct : null,
          weightPct: profile.equityRatioPct,
          prevNav: nav.nav,
        })
      }
    }

    // 美股重仓但未登记 QDII_INDEX_MAP 的宽基指数基金：优先走登记的海外指数代理（使用真实季报仓位）
    const usDominated = isUsDominatedHoldings(profile.holdings)
    if (estimate == null && usDominated) {
      const proxy = await estimateByIndexProxy(symbol, today, {
        nav,
        equityRatioPct: profile.equityRatioPct,
        reportDate: profile.reportDate,
      })
      if (proxy) {
        estimate = proxy.estimate
        estimateTradingDate = proxy.tradingDate
      }
    }

    // 普通持仓驱动：重仓 A/H/美股实时行情 + 残差指数（仅采纳新鲜交易日的报价；美股重仓基金禁止混入 A 股残差指数）
    if (estimate == null) {
      const codes = profile.holdings.map((h) => h.code)
      const residIndex = usDominated ? null : await residualIndexFor(symbol)
      const dated = await stockChangesBatchDated(residIndex ? [...codes, residIndex] : codes)
      const changes = new Map<string, number>()
      let latestDate: string | undefined
      for (const [code, item] of dated) {
        if (item.suspended || !isUnderlyingQuoteFresh(code, item.tradingDate, prevNavDay, today)) continue
        changes.set(code, item.changePct)
        if (item.tradingDate && (!latestDate || item.tradingDate > latestDate)) latestDate = item.tradingDate
      }
      estimateTradingDate = latestDate
      const indexChange = residIndex ? (changes.get(residIndex) ?? 0) : 0
      estimate = estimateFund({
        holdings: profile.holdings,
        equityRatioPct: profile.equityRatioPct,
        indexChangePct: indexChange,
        stockChanges: changes,
        prevNav: nav.nav,
      })
    }

    if (estimate == null) return null
    const confidencePct = await calibratedConfidence(symbol, estimate.confidencePct)
    const result: FundEstimateResult = {
      estimate: { ...estimate, confidencePct },
      prevNav: nav.nav,
      prevNavDate: nav.date,
      reportDate: profile.reportDate,
      tradingDate: estimateTradingDate,
    }
    estimateCache.set(symbol, { at: Date.now(), result })
    return result
  } catch {
    // 无持仓报文（FOF 等）：若名称能解析出登记过的指数、且代理行情一致，给一条**代理估值**。
    // 约束见 index-proxy.ts：不猜基准、代理不一致即放弃、置信度封顶、仓位是显式假设值。
    const proxy = await estimateByIndexProxy(symbol, today)
    if (proxy) estimateCache.set(symbol, { at: Date.now(), result: proxy })
    return proxy
  }
}

/**
 * 指数代理估值：只对**名称能匹配登记指数**的基金生效（当前登记标普500 / 纳斯达克100）。
 * 仓位是假设值（FOF 无披露），因此置信度封顶；任何一步不满足即返回 null（宁可「—」）。
 */
async function estimateByIndexProxy(
  symbol: string,
  today: string,
  known?: { nav: { nav: number; date: Date }; equityRatioPct: number; reportDate: string },
): Promise<FundEstimateResult | null> {
  const [name, nav] = await Promise.all([
    fundShortName(symbol),
    known ? Promise.resolve(known.nav) : latestNav(symbol).catch(() => null),
  ])
  const rule = resolveIndexProxy(name)
  if (!rule || !nav) return null
  const prevNavDay = cnDayKey(nav.date)
  const dated = await stockChangesBatchDated(rule.proxies)
  const changes = new Map<string, number>()
  let latestDate: string | undefined
  for (const code of rule.proxies) {
    const item = dated.get(code)
    if (!item || !isUnderlyingQuoteFresh(code, item.tradingDate, prevNavDay, today)) continue
    changes.set(code, item.changePct)
    if (item.tradingDate && (!latestDate || item.tradingDate > latestDate)) latestDate = item.tradingDate
  }
  const changePct = pickConsistentProxyChange(changes, rule.proxies)
  if (changePct == null) return null
  const weightPct = known ? known.equityRatioPct : INDEX_PROXY_WEIGHT_PCT
  const linked = estimateLinkedFund({
    etfCode: rule.proxies[0],
    etfName: rule.label,
    etfChangePct: changePct,
    weightPct,
    prevNav: nav.nav,
  })
  return {
    estimate: {
      ...linked,
      confidencePct: known ? linked.confidencePct : Math.min(linked.confidencePct, INDEX_PROXY_CONFIDENCE_CAP),
    },
    prevNav: nav.nav,
    prevNavDate: nav.date,
    reportDate: known?.reportDate ?? '',
    tradingDate: latestDate,
  }
}

/** 校准置信度 = 覆盖率 × 误差衰减；校准样本不足时不惩罚（模型太年轻） */
async function calibratedConfidence(symbol: string, coveragePct: number): Promise<number> {
  try {
    const since = new Date(Date.now() - 30 * 86400000)
    const rows = await prisma.fundCalibration.findMany({
      where: { symbol, date: { gte: since } },
      orderBy: { date: 'asc' },
    })
    if (rows.length === 0) return coveragePct
    const points = calibrationSamplesForConfidence(rows).map((r) => ({
      date: r.date.toISOString().slice(0, 10),
      estReturn: r.estReturn,
      officialReturn: r.officialReturn,
      error: r.error,
    }))
    return calibratedConfidencePct(coveragePct, summarizeCalibration(points)).confidencePct
  } catch {
    return coveragePct
  }
}

interface FundMinuteEstimate {
  points: IntradayPoint[]
  prevClose: number | null
  baseNavDate: Date | null
  confidencePct: number | null
}

/** 分钟级估值序列：重仓股（A 股分钟线）+ 残差指数分钟线合成；
 *  低置信与 QDII 指数驱动基金不产出（避免把不可靠/海外隔夜口径画进当日曲线） */
export async function fundEstimateMinuteSeries(symbol: string, now = new Date()): Promise<FundMinuteEstimate> {
  const empty = { points: [], prevClose: null, baseNavDate: null, confidencePct: null }
  const day = cnDayKey(now)
  const currentPoints = (points: IntradayPoint[]) => points.filter((point) => (
    Number.isFinite(point.t) && point.t <= now.getTime() && cnDayKey(new Date(point.t)) === day
  ))
  try {
    // 置信度护栏：内部模型低于置信度下限时不产出分钟序列（回落到官方净值口径）
    const est = await fundEstimate(symbol)
    if (est && est.estimate.confidencePct < CONFIDENCE_FLOOR) return empty
    if (QDII_INDEX_MAP[symbol] != null) return empty // 海外指数无 A 股分钟线，白天不画分时

    const [profile, nav] = await Promise.all([fundProfile(symbol), latestNav(symbol)])
    if (cnDayKey(nav.date) >= day) return empty
    if (!profile.etfCode && isUsDominatedHoldings(profile.holdings)) return empty
    const basis = {
      prevClose: nav.nav,
      baseNavDate: new Date(`${cnDayKey(nav.date)}T00:00:00Z`),
      confidencePct: est?.estimate.confidencePct ?? null,
    }

    // 联接基金：目标 ETF 分钟线 × 仓位
    if (profile.etfCode) {
      const etfSeries = await intradaySeries(profile.etfCode)
      if (!etfSeries?.prevClose || etfSeries.prevClose <= 0) return empty
      const weight = profile.equityRatioPct / 100
      const etfPrevClose = etfSeries.prevClose
      const points = currentPoints(etfSeries.points).map((p) => ({
        t: p.t,
        price: nav.nav * (1 + (p.price / etfPrevClose - 1) * weight),
      }))
      return { points, ...basis }
    }

    const residIndex = await residualIndexFor(symbol)
    const indexSeries = await tencentMinuteSeries(residIndex)
    if (!indexSeries?.prevClose || indexSeries.prevClose <= 0) return empty
    const indexPoints = currentPoints(indexSeries.points)
    if (indexPoints.length === 0) return empty

    const stockSeries = new Map<string, { points: IntradayPoint[]; prevClose: number | null }>()
    await Promise.all(
      profile.holdings.map(async (h) => {
        const s = await intradaySeries(h.code)
        if (!s?.prevClose || s.prevClose <= 0) return
        const points = currentPoints(s.points)
        if (points.length > 0) stockSeries.set(h.code, { points, prevClose: s.prevClose })
      }),
    )

    const points = estimateMinuteSeries(profile.holdings, profile.equityRatioPct, nav.nav, stockSeries, {
      points: indexPoints,
      prevClose: indexSeries.prevClose,
    }, indexSeries.prevClose)
    return { points, ...basis }
  } catch {
    return empty
  }
}
