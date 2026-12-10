/**
 * 深度投资行为体检引擎（纯函数）：
 * 完全基于不可变交易流水与真实收盘价序列，从 5 个行为金融维度诊断交易习惯：
 * 1) 买入温度计（过去 1 年价格分位 + 绿盘低吸 vs 红盘追高）；
 * 2) 卖出后 30/90 日双周期跟踪（逃顶胜率、卖飞机会成本 ¥、Top 5 案例）；
 * 3) 处置效应诊断（盈利仓 vs 亏损仓持有天数对比，识别「赚一点就跑、亏了死扛」）；
 * 4) 大跌日纪律（标的当日跌幅 ≤ -2% 时的买入 vs 卖出行为）；
 * 5) 持有期胜率曲线与交易活跃度/费用统计。
 */

export interface BehaviorTx {
  id: string
  assetId: string
  assetName: string
  symbol: string
  cls: string
  type: string
  amount: number
  fee: number
  price: number | null
  occurredAt: string // YYYY-MM-DD
  internal: boolean
}

export interface BehaviorPricePoint {
  date: string
  close: number
}

export interface BehaviorHolding {
  assetId: string
  assetName: string
  symbol: string
  earliestBuyDate: string | null
  unrealized: number
  unrealizedPct: number | null
  value: number
}

export interface BuyZoneStat {
  zone: 'LOW' | 'MID' | 'HIGH'
  label: string
  count: number
  amount: number
  amountShare: number
}

export interface SellFollowUpCase {
  id: string
  assetName: string
  symbol: string
  sellDate: string
  sellAmount: number
  sellPrice: number
  after30Pct: number | null
  after90Pct: number | null
  impact90Cny: number | null
}

export interface HoldingDurationBucket {
  label: string
  count: number
  winRate: number | null
  avgReturnPct: number | null
  totalValue: number
}

export interface DispositionStats {
  winningCount: number
  losingCount: number
  winningAvgDays: number | null
  losingAvgDays: number | null
  ratio: number | null // losingAvgDays / winningAvgDays; > 1.3 表示倾向死扛亏损
  verdict: 'RUN_WINNERS' | 'BALANCED' | 'HOLD_LOSERS' | 'INSUFFICIENT'
  summary: string
}

export interface CrashDayDiscipline {
  crashBuyCount: number
  crashBuyAmount: number
  crashSellCount: number
  crashSellAmount: number
  dipBuyRatio: number | null // 绿盘日买入金额 / 有日涨跌样本的总买入金额
}

export interface TradingActivityStats {
  totalActiveTrades: number
  totalFees: number
  avgTradesPerMonth: number
  busiestMonth: { month: string; count: number } | null
}

export interface BehaviorAuditResult {
  analyzedBuys: number
  contrarianRatio: number | null
  buyZones: BuyZoneStat[]
  crashDiscipline: CrashDayDiscipline
  analyzedSells: number
  escapeWinRate30d: number | null
  escapeWinRate90d: number | null
  avgPostSell30dPct: number | null
  avgPostSell90dPct: number | null
  netSellImpact90Cny: number // 负值 = 卖飞机会成本，正值 = 逃顶保护金额
  missedGainsTop: SellFollowUpCase[]
  bestEscapesTop: SellFollowUpCase[]
  disposition: DispositionStats
  activity: TradingActivityStats
  durationBuckets: HoldingDurationBucket[]
}

function addDays(dateStr: string, days: number): string {
  const dt = new Date(`${dateStr}T00:00:00Z`)
  dt.setUTCDate(dt.getUTCDate() + days)
  return dt.toISOString().slice(0, 10)
}

function findPriceNear(series: BehaviorPricePoint[], targetDate: string, maxLagDays = 10): number | null {
  let candidate: BehaviorPricePoint | null = null
  for (const pt of series) {
    if (pt.date >= targetDate) {
      candidate = pt
      break
    }
  }
  if (!candidate) return null
  const diffDays =
    (new Date(`${candidate.date}T00:00:00Z`).getTime() - new Date(`${targetDate}T00:00:00Z`).getTime()) / 86_400_000
  return diffDays <= maxLagDays && candidate.close > 0 ? candidate.close : null
}

function findDailyReturnOn(series: BehaviorPricePoint[], dateStr: string): number | null {
  let idx = -1
  for (let i = 0; i < series.length; i++) {
    if (series[i].date <= dateStr) idx = i
    else break
  }
  if (idx <= 0) return null
  const cur = series[idx]
  const prev = series[idx - 1]
  const gapDays =
    (new Date(`${dateStr}T00:00:00Z`).getTime() - new Date(`${cur.date}T00:00:00Z`).getTime()) / 86_400_000
  if (gapDays > 5 || prev.close <= 0) return null
  return (cur.close - prev.close) / prev.close
}

export function analyzeTradingBehavior(
  transactions: BehaviorTx[],
  priceSeriesByAsset: Map<string, BehaviorPricePoint[]>,
  holdings: BehaviorHolding[],
  todayDate: string,
): BehaviorAuditResult {
  // 1. 买入温度计（过去 1 年价格分位） + 大跌日/绿盘日纪律
  const zoneMap = {
    LOW: { count: 0, amount: 0 },
    MID: { count: 0, amount: 0 },
    HIGH: { count: 0, amount: 0 },
  }
  let analyzedBuys = 0
  let dipBuyAmount = 0
  let totalDayReturnBuyAmount = 0
  let crashBuyCount = 0
  let crashBuyAmount = 0
  let crashSellCount = 0
  let crashSellAmount = 0

  const monthCounts = new Map<string, number>()
  let totalActiveTrades = 0
  let totalFees = 0

  for (const tx of transactions) {
    if (tx.internal || tx.cls === 'CASH' || tx.cls === 'REAL_ESTATE') continue
    if (tx.type !== 'BUY' && tx.type !== 'SELL') continue

    totalActiveTrades += 1
    totalFees += Math.max(0, tx.fee)
    const ym = tx.occurredAt.slice(0, 7)
    monthCounts.set(ym, (monthCounts.get(ym) ?? 0) + 1)

    const series = priceSeriesByAsset.get(tx.assetId)
    if (!series || series.length < 2) continue

    const dayRet = findDailyReturnOn(series, tx.occurredAt)
    if (dayRet != null) {
      if (tx.type === 'BUY') {
        totalDayReturnBuyAmount += Math.max(0, tx.amount)
        if (dayRet < 0) dipBuyAmount += Math.max(0, tx.amount)
        if (dayRet <= -0.02) {
          crashBuyCount += 1
          crashBuyAmount += Math.max(0, tx.amount)
        }
      } else if (tx.type === 'SELL' && dayRet <= -0.02) {
        crashSellCount += 1
        crashSellAmount += Math.max(0, tx.amount)
      }
    }

    if (tx.type !== 'BUY' || series.length < 20) continue
    const windowStart = addDays(tx.occurredAt, -365)
    const prior = series.filter((p) => p.date >= windowStart && p.date <= tx.occurredAt)
    if (prior.length < 15) continue
    const buyPrice = tx.price && tx.price > 0 ? tx.price : prior[prior.length - 1].close
    const min = Math.min(...prior.map((p) => p.close))
    const max = Math.max(...prior.map((p) => p.close))
    if (max <= min) continue
    const pctile = Math.min(1, Math.max(0, (buyPrice - min) / (max - min)))
    const zone = pctile < 0.3 ? 'LOW' : pctile <= 0.7 ? 'MID' : 'HIGH'
    zoneMap[zone].count += 1
    zoneMap[zone].amount += Math.max(0, tx.amount)
    analyzedBuys += 1
  }

  const totalBuyAmt = zoneMap.LOW.amount + zoneMap.MID.amount + zoneMap.HIGH.amount
  const buyZones: BuyZoneStat[] = [
    { zone: 'LOW', label: '低位抄底区（<30% 分位）', count: zoneMap.LOW.count, amount: zoneMap.LOW.amount, amountShare: totalBuyAmt > 0 ? zoneMap.LOW.amount / totalBuyAmt : 0 },
    { zone: 'MID', label: '中位常态区（30%–70%）', count: zoneMap.MID.count, amount: zoneMap.MID.amount, amountShare: totalBuyAmt > 0 ? zoneMap.MID.amount / totalBuyAmt : 0 },
    { zone: 'HIGH', label: '高位追涨区（>70% 分位）', count: zoneMap.HIGH.count, amount: zoneMap.HIGH.amount, amountShare: totalBuyAmt > 0 ? zoneMap.HIGH.amount / totalBuyAmt : 0 },
  ]
  const contrarianRatio = totalBuyAmt > 0 ? zoneMap.LOW.amount / totalBuyAmt : null

  // 2. 卖出后 30 / 90 日双周期跟踪
  const sellCases: SellFollowUpCase[] = []
  for (const tx of transactions) {
    if (tx.internal || tx.type !== 'SELL' || tx.cls === 'CASH' || tx.cls === 'REAL_ESTATE') continue
    const series = priceSeriesByAsset.get(tx.assetId)
    if (!series || series.length < 5) continue
    const basePrice = tx.price && tx.price > 0 ? tx.price : findPriceNear(series, tx.occurredAt, 5)
    if (!basePrice || basePrice <= 0) continue
    const p30 = findPriceNear(series, addDays(tx.occurredAt, 30), 12)
    const p90 = findPriceNear(series, addDays(tx.occurredAt, 90), 14)
    if (p30 == null && p90 == null) continue
    const after30Pct = p30 != null ? (p30 - basePrice) / basePrice : null
    const after90Pct = p90 != null ? (p90 - basePrice) / basePrice : null
    const impact90Cny = after90Pct != null ? -tx.amount * after90Pct : after30Pct != null ? -tx.amount * after30Pct : null
    sellCases.push({
      id: tx.id,
      assetName: tx.assetName,
      symbol: tx.symbol,
      sellDate: tx.occurredAt,
      sellAmount: tx.amount,
      sellPrice: basePrice,
      after30Pct,
      after90Pct,
      impact90Cny,
    })
  }

  const with30 = sellCases.filter((c) => c.after30Pct != null)
  const with90 = sellCases.filter((c) => c.after90Pct != null)
  const escapeWinRate30d = with30.length > 0 ? with30.filter((c) => (c.after30Pct ?? 0) <= 0).length / with30.length : null
  const escapeWinRate90d = with90.length > 0 ? with90.filter((c) => (c.after90Pct ?? 0) <= 0).length / with90.length : null
  const avgPostSell30dPct = with30.length > 0 ? with30.reduce((s, c) => s + (c.after30Pct ?? 0), 0) / with30.length : null
  const avgPostSell90dPct = with90.length > 0 ? with90.reduce((s, c) => s + (c.after90Pct ?? 0), 0) / with90.length : null
  const netSellImpact90Cny = sellCases.reduce((s, c) => s + (c.impact90Cny ?? 0), 0)

  const rankPct = (c: SellFollowUpCase) => c.after90Pct ?? c.after30Pct ?? 0
  const missedGainsTop = [...sellCases]
    .filter((c) => rankPct(c) > 0)
    .sort((a, b) => rankPct(b) - rankPct(a))
    .slice(0, 5)
  const bestEscapesTop = [...sellCases]
    .filter((c) => rankPct(c) < 0)
    .sort((a, b) => rankPct(a) - rankPct(b))
    .slice(0, 5)

  // 3. 持有期与胜率曲线 + 处置效应诊断
  const todayMs = new Date(`${todayDate}T00:00:00Z`).getTime()
  const buckets = [
    { label: '短线（<30 天）', min: 0, max: 30, items: [] as BehaviorHolding[] },
    { label: '中期（30–90 天）', min: 30, max: 90, items: [] as BehaviorHolding[] },
    { label: '跨季（90–365 天）', min: 90, max: 365, items: [] as BehaviorHolding[] },
    { label: '长持（>1 年）', min: 365, max: Infinity, items: [] as BehaviorHolding[] },
  ]

  const winDays: number[] = []
  const loseDays: number[] = []

  for (const h of holdings) {
    if (!h.earliestBuyDate || h.value <= 0) continue
    const days = Math.max(0, (todayMs - new Date(`${h.earliestBuyDate}T00:00:00Z`).getTime()) / 86_400_000)
    const hit = buckets.find((b) => days >= b.min && days < b.max)
    if (hit) hit.items.push(h)
    if (h.unrealized > 0) winDays.push(days)
    else if (h.unrealized < 0) loseDays.push(days)
  }

  const winningAvgDays = winDays.length > 0 ? Math.round(winDays.reduce((a, b) => a + b, 0) / winDays.length) : null
  const losingAvgDays = loseDays.length > 0 ? Math.round(loseDays.reduce((a, b) => a + b, 0) / loseDays.length) : null
  const ratio = winningAvgDays && losingAvgDays && winningAvgDays > 0 ? losingAvgDays / winningAvgDays : null

  let disposition: DispositionStats
  if (ratio == null) {
    disposition = {
      winningCount: winDays.length,
      losingCount: loseDays.length,
      winningAvgDays,
      losingAvgDays,
      ratio: null,
      verdict: 'INSUFFICIENT',
      summary: '当前持仓盈利或亏损样本不足，暂无法评估处置效应。',
    }
  } else if (ratio >= 1.3) {
    disposition = {
      winningCount: winDays.length,
      losingCount: loseDays.length,
      winningAvgDays,
      losingAvgDays,
      ratio,
      verdict: 'HOLD_LOSERS',
      summary: `亏损仓位平均持有 ${losingAvgDays} 天，明显长于盈利仓位 ${winningAvgDays} 天，存在「死扛亏损、过早止盈」倾向。`,
    }
  } else if (ratio <= 0.78) {
    disposition = {
      winningCount: winDays.length,
      losingCount: loseDays.length,
      winningAvgDays,
      losingAvgDays,
      ratio,
      verdict: 'RUN_WINNERS',
      summary: `盈利仓位平均持有 ${winningAvgDays} 天，长于亏损仓位 ${losingAvgDays} 天，具备「让利润奔跑」特征。`,
    }
  } else {
    disposition = {
      winningCount: winDays.length,
      losingCount: loseDays.length,
      winningAvgDays,
      losingAvgDays,
      ratio,
      verdict: 'BALANCED',
      summary: `盈利仓位（${winningAvgDays} 天）与亏损仓位（${losingAvgDays} 天）持有周期接近，处置习惯较均衡。`,
    }
  }

  const durationBuckets: HoldingDurationBucket[] = buckets.map((b) => {
    const wins = b.items.filter((h) => h.unrealized >= 0).length
    const withPct = b.items.filter((h) => h.unrealizedPct != null)
    return {
      label: b.label,
      count: b.items.length,
      winRate: b.items.length > 0 ? wins / b.items.length : null,
      avgReturnPct:
        withPct.length > 0 ? withPct.reduce((s, h) => s + (h.unrealizedPct ?? 0), 0) / withPct.length : null,
      totalValue: b.items.reduce((s, h) => s + h.value, 0),
    }
  })

  const sortedMonths = [...monthCounts.entries()].sort((a, b) => b[1] - a[1])
  const busiestMonth = sortedMonths[0] ? { month: sortedMonths[0][0], count: sortedMonths[0][1] } : null
  const avgTradesPerMonth = monthCounts.size > 0 ? totalActiveTrades / monthCounts.size : 0

  return {
    analyzedBuys,
    contrarianRatio,
    buyZones,
    crashDiscipline: {
      crashBuyCount,
      crashBuyAmount,
      crashSellCount,
      crashSellAmount,
      dipBuyRatio: totalDayReturnBuyAmount > 0 ? dipBuyAmount / totalDayReturnBuyAmount : null,
    },
    analyzedSells: sellCases.length,
    escapeWinRate30d,
    escapeWinRate90d,
    avgPostSell30dPct,
    avgPostSell90dPct,
    netSellImpact90Cny,
    missedGainsTop,
    bestEscapesTop,
    disposition,
    activity: {
      totalActiveTrades,
      totalFees,
      avgTradesPerMonth,
      busiestMonth,
    },
    durationBuckets,
  }
}
