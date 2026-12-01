import { prisma } from './db'
import { scopedDb, type FamilyCtx } from './scoped'
import { getSession } from './session'
import { loadEngineState, loadBenchmarkSeries } from './queries'
import { loadTradingDayInputs, tradingDayReviewInputs } from './services/trading-day-performance'
import { alignBenchmark, BENCHMARK_INDICES, DEFAULT_BENCHMARK_SYMBOL } from './engine/benchmark'
import { performanceBetween, type PerformanceRange } from './engine/period-performance'
import { buildReviewResult, type ReviewPeriod, type ReviewResult } from './engine/review'
import { reviewGroupHeatmap, type ReviewGroupHeatmapTile } from './engine/review-groups'
import { dateKeyAt } from './engine/watch-market'
import { pendingFundPurchasesAt, pendingSettlementsAt, roundMoney } from './engine/ledger'

/** 保存复盘时冻结的指标（metricsSnapshot）——用于展示「保存以来数据差异」 */
export interface SavedReviewMetrics {
  amount?: number | null
  pct?: number | null
  mwrPct?: number | null
  benchmarkSymbol?: string
  benchmarkPct?: number | null
  alphaPct?: number | null
  maxDrawdown?: number | null
  valuationCoverage?: number | null
  reconciliationAmount?: number | null
}

export interface SavedReviewView {
  id: string
  status: 'DRAFT' | 'COMPLETED'
  note: string
  authorName: string
  completedAt: string | null
  updatedAt: string
  /** 保存时冻结的指标；解析失败为 null */
  metrics: SavedReviewMetrics | null
}

export function parseSavedReviewMetrics(value: string): SavedReviewMetrics | null {
  try {
    const parsed = JSON.parse(value) as unknown
    return parsed && typeof parsed === 'object' ? parsed as SavedReviewMetrics : null
  } catch {
    return null
  }
}

export interface ReviewPendingSettlementView {
  id: string
  assetName: string
  accountName: string
  amount: number
  originalAmount: number
  currency: string
  soldAt: string | null
  settlementDate: string
}

export interface ReviewPendingPurchaseView {
  id: string
  assetName: string
  accountName: string
  amount: number
  originalAmount: number
  currency: string
  orderedAt: string
  navDate: string
}

export interface ReviewPageData {
  ctx: FamilyCtx
  period: ReviewPeriod
  range: PerformanceRange
  benchmarkSymbol: string
  benchmarks: typeof BENCHMARK_INDICES
  result: ReviewResult
  /** 归因步的分组收益热力图，TWR 与分组收益历史同源。 */
  groupHeatmap: ReviewGroupHeatmapTile[]
  strategyByAsset: Map<string, string>
  inTransit: number
  pendingPurchases: ReviewPendingPurchaseView[]
  pendingSettlements: ReviewPendingSettlementView[]
  savedReview: SavedReviewView | null
  month: string | null
  date: string | null
  currentMonth: string
  currentDate: string
}

function benchmarkFrom(value?: string): string {
  return BENCHMARK_INDICES.some((item) => item.symbol === value) ? value! : DEFAULT_BENCHMARK_SYMBOL
}

function periodFrom(value?: string): ReviewPeriod {
  return value === 'THIS_DAY' || value === 'THIS_WEEK' || value === 'THIS_QUARTER' ? value : 'THIS_MONTH'
}

export async function getReviewPageData(options: {
  period?: string
  benchmark?: string
  month?: string
  date?: string
} = {}, ctxOverride?: FamilyCtx): Promise<ReviewPageData | null> {
  const ctx = ctxOverride ?? await getSession()
  if (!ctx) return null
  const period = periodFrom(options.period)
  const now = new Date()
  const today = dateKeyAt(now)
  const currentMonth = today.slice(0, 7)
  const benchmarkSymbol = benchmarkFrom(options.benchmark)
  const db = scopedDb(prisma, ctx)
  const [state, rawAssets, rawAccounts] = await Promise.all([
    loadEngineState(ctx),
    db.asset.findMany({ select: { id: true, name: true, style: true, strategyGroup: true } }),
    db.account.findMany({ select: { id: true, name: true } }),
  ])
  const { range, portfolioSeries, assets: marketAssets, transactions, rateAt, cutoff } =
    tradingDayReviewInputs(await loadTradingDayInputs(state, now), period, now, options)
  const selectedMonth = period === 'THIS_MONTH' ? range.startDate.slice(0, 7) : null
  const selectedDate = period === 'THIS_DAY' ? range.startDate : null
  const styles = new Map(rawAssets.map((asset) => [asset.id, asset.style]))
  const strategyByAsset = new Map(rawAssets.map(({ id, strategyGroup }) => [id, strategyGroup]))
  const assets = marketAssets.map((asset) => ({ ...asset, style: styles.get(asset.assetId) ?? null }))
  const groupHeatmap = reviewGroupHeatmap(
    assets.map((asset) => ({
      cls: asset.cls,
      strategyGroup: strategyByAsset.get(asset.assetId),
      series: asset.series,
    })),
    range.startDate,
    range.endDate,
  )
  const benchmarkStart = new Date(`${range.startDate}T00:00:00Z`)
  benchmarkStart.setUTCDate(benchmarkStart.getUTCDate() - 10)
  const [benchmarkPoints, savedReview] = await Promise.all([
    loadBenchmarkSeries(
      benchmarkSymbol,
      benchmarkStart,
      new Date(`${range.endDate}T23:59:59Z`),
    ),
    db.portfolioReview.findFirst({
      where: {
        period,
        startDate: new Date(`${range.startDate}T00:00:00Z`),
      },
    }),
  ])

  const preliminary = performanceBetween(portfolioSeries, range.startDate, range.endDate, range.label)
  const aligned = alignBenchmark(preliminary.curve.map((point) => point.date), benchmarkPoints)
  const benchmarkPct = [...aligned].reverse().find((value) => value != null) ?? null
  const result = buildReviewResult({
    portfolioSeries,
    assets,
    transactions,
    startDate: range.startDate,
    endDate: range.endDate,
    label: range.label,
    benchmarkPct,
    rateAt: (currency, date) => rateAt(currency, date),
  })
  const assetNameById = new Map(rawAssets.map((asset) => [asset.id, asset.name]))
  const accountNameById = new Map(rawAccounts.map((account) => [account.id, account.name]))
  const settlementsAtRangeEnd = pendingSettlementsAt(transactions, cutoff, true)
  const purchasesAtRangeEnd = pendingFundPurchasesAt(transactions, cutoff, true)
  const pendingSettlements = settlementsAtRangeEnd.map((settlement) => ({
    id: settlement.sellTxId,
    assetName: settlement.sellAssetId
      ? assetNameById.get(settlement.sellAssetId) ?? '基金赎回'
      : '基金赎回',
    accountName: accountNameById.get(settlement.accountId) ?? '资金账户',
    amount: settlement.amount * rateAt(settlement.currency, new Date(`${range.endDate}T00:00:00Z`)),
    originalAmount: settlement.amount,
    currency: settlement.currency,
    soldAt: settlement.soldAt ? dateKeyAt(settlement.soldAt) : null,
    settlementDate: dateKeyAt(settlement.settlementDate),
  }))
  const pendingPurchases = purchasesAtRangeEnd.map((purchase) => ({
    id: purchase.buyTxId,
    assetName: assetNameById.get(purchase.assetId) ?? '基金申购',
    accountName: accountNameById.get(purchase.accountId) ?? '基金账户',
    amount: purchase.amount * rateAt(purchase.currency, new Date(`${range.endDate}T00:00:00Z`)),
    originalAmount: purchase.amount,
    currency: purchase.currency,
    orderedAt: dateKeyAt(purchase.orderedAt),
    navDate: dateKeyAt(purchase.navDate),
  }))
  const inTransit = roundMoney(
    pendingSettlements.reduce((sum, settlement) => sum + settlement.amount, 0)
    + pendingPurchases.reduce((sum, purchase) => sum + purchase.amount, 0),
  )

  return {
    ctx,
    period,
    range,
    benchmarkSymbol,
    benchmarks: BENCHMARK_INDICES,
    result,
    groupHeatmap,
    strategyByAsset,
    inTransit,
    pendingPurchases,
    pendingSettlements,
    savedReview: savedReview ? {
      id: savedReview.id,
      status: savedReview.status,
      note: savedReview.note,
      authorName: savedReview.authorName,
      completedAt: savedReview.completedAt?.toISOString() ?? null,
      updatedAt: savedReview.updatedAt.toISOString(),
      metrics: parseSavedReviewMetrics(savedReview.metricsSnapshot),
    } : null,
    month: selectedMonth,
    date: selectedDate,
    currentMonth,
    currentDate: today,
  }
}
