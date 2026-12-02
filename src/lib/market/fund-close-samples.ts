import { prisma } from '@/lib/db'
import { isChinaFundTradingDay } from '@/lib/engine/china-trading-calendar'
import { estimateFund, estimateLinkedFund } from '@/lib/engine/fund-estimate'
import { QDII_INDEX_MAP } from '@/lib/engine/fund-order'
import { residualIndexFor } from './fund-engine'
import { cnDayKey, fetchNavSeries, fundProfile, latestNav } from './fund-holdings'
import { exchangeTimeToIso } from './quote-time'
import { parseSymbol, toTencentCode } from './symbols'
import { tencentQuoteMany } from './tencent'

const DAY_MS = 86_400_000

function priorChinaFundDay(close: Date): string {
  let previous = new Date(close.getTime() - DAY_MS)
  while (!isChinaFundTradingDay(previous)) previous = new Date(previous.getTime() - DAY_MS)
  return cnDayKey(previous)
}

/** Independently sample the onshore model using completed, same-session exchange quotes. */
export async function collectFundCloseSample(symbol: string, name: string, now: Date): Promise<boolean> {
  const day = cnDayKey(now)
  const marketAsOf = new Date(`${day}T15:00:00+08:00`)
  if (now < marketAsOf || !isChinaFundTradingDay(now) || QDII_INDEX_MAP[symbol] || /QDII/i.test(name)) return false

  const [profile, latest] = await Promise.all([fundProfile(symbol), latestNav(symbol)])
  if (!(profile.equityRatioPct > 0 && profile.equityRatioPct <= 100) || !profile.reportDate || profile.reportDate >= day) return false
  const baseDay = priorChinaFundDay(marketAsOf)
  const latestDay = cnDayKey(latest.date)
  const baseNav = latestDay === baseDay ? latest.nav : latestDay === day
    ? (await fetchNavSeries(symbol)).findLast((point) => cnDayKey(new Date(point.x)) === baseDay)?.y
    : null
  if (baseNav == null || !Number.isFinite(baseNav) || baseNav <= 0) return false

  const positions = profile.etfCode ? [profile.etfCode] : profile.holdings.map((holding) => holding.code)
  if (positions.length === 0 || positions.some((code) => parseSymbol(code, 'EXCHANGE').market !== 'CN_A')) return false
  const index = profile.etfCode ? '' : await residualIndexFor(symbol, day)
  const codes = new Map<string, string>()
  for (const position of index ? [...positions, index] : positions) {
    const code = toTencentCode(parseSymbol(position, 'EXCHANGE'))
    if (!code) return false
    codes.set(position, code.toLowerCase())
  }
  const quotes = await tencentQuoteMany([...new Set(codes.values())])
  const changes = new Map<string, number>()
  const quotedAt: Record<string, string> = {}
  for (const [position, code] of codes) {
    const quote = quotes.get(code)
    const exchangeAt = quote?.exchangeTime && exchangeTimeToIso(quote.exchangeTime, 'CN_A')
    const quoteMs = exchangeAt ? Date.parse(exchangeAt) : NaN
    if (!quote || !exchangeAt || !Number.isFinite(quote.changePct) || !Number.isFinite(quoteMs)
      || quoteMs < marketAsOf.getTime() || quoteMs > now.getTime() || cnDayKey(new Date(quoteMs)) !== day) return false
    changes.set(position, quote.changePct * 100)
    quotedAt[position] = exchangeAt
  }

  const estimate = profile.etfCode
    ? estimateLinkedFund({
      etfCode: profile.etfCode,
      etfName: profile.etfName ?? profile.etfCode,
      etfChangePct: changes.get(profile.etfCode) ?? null,
      weightPct: profile.equityRatioPct,
      prevNav: baseNav,
    })
    : estimateFund({
      holdings: profile.holdings,
      equityRatioPct: profile.equityRatioPct,
      indexChangePct: changes.get(index) ?? 0,
      stockChanges: changes,
      prevNav: baseNav,
    })
  const sample = {
    estimateReturn: estimate.estimatedNav / baseNav - 1,
    estimatedNav: estimate.estimatedNav,
    confidence: estimate.confidencePct / 100,
    detail: JSON.stringify({ contributions: estimate.contributions, quotedAt, residualIndex: index || null, reportDate: profile.reportDate }),
    baseNavDate: new Date(`${baseDay}T00:00:00Z`),
  }
  if (!Number.isFinite(sample.estimatedNav) || sample.estimatedNav <= 0) return false
  await prisma.fundEstimate.upsert({
    where: { symbol_marketAsOf_closeSample: { symbol, marketAsOf, closeSample: true } },
    create: { symbol, marketAsOf, closeSample: true, ...sample },
    update: sample,
  })
  return true
}

/** Match close samples only to the same official NAV day and its preceding official NAV. */
export async function calibrateFundCloseSamples(symbol: string, now: Date): Promise<number> {
  const rows = await prisma.fundEstimate.findMany({
    where: { symbol, closeSample: true, marketAsOf: { gte: new Date(now.getTime() - 30 * DAY_MS), lte: now } },
    select: { marketAsOf: true, baseNavDate: true, estimateReturn: true },
  })
  if (rows.length === 0) return 0
  const officials = (await fetchNavSeries(symbol))
    .map((point) => ({ day: cnDayKey(new Date(point.x)), officialReturn: point.equityReturn / 100 }))
    .sort((a, b) => a.day.localeCompare(b.day))
  const byDay = new Map(officials.map((point, index) => [point.day, { ...point, baseDay: officials[index - 1]?.day }]))
  let calibrated = 0
  for (const { marketAsOf, baseNavDate, estimateReturn } of rows) {
    if (!marketAsOf || !baseNavDate || !Number.isFinite(estimateReturn)) continue
    const day = cnDayKey(marketAsOf)
    const official = byDay.get(day)
    if (!official || !Number.isFinite(official.officialReturn) || official.baseDay !== cnDayKey(baseNavDate)) continue
    const date = new Date(`${day}T00:00:00Z`)
    const point = {
      estReturn: estimateReturn,
      officialReturn: official.officialReturn,
      error: estimateReturn - official.officialReturn,
      sampleAsOf: marketAsOf,
    }
    await prisma.fundCalibration.upsert({
      where: { symbol_date: { symbol, date } },
      create: { symbol, date, ...point },
      update: point,
    })
    calibrated++
  }
  return calibrated
}
