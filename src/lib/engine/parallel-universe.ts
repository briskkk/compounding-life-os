/**
 * 平行宇宙回测引擎（纯函数）：
 * 使用用户账本里真实的外部出入金日期与金额，在同期基准指数上执行同日等额申赎，
 * 量化「真实组合」相对「无脑定投基准」的真实人民币 Alpha。
 */

export interface PortfolioUniversePoint {
  date: string
  investable: number
  contributions: number
}

export interface BenchmarkPricePoint {
  date: string
  close: number
}

export interface ParallelComparisonPoint {
  date: string
  actual: number
  parallel: number
  diff: number
}

export interface ParallelUniverseResult {
  startDate: string
  endDate: string
  actualStart: number
  actualEnd: number
  parallelEnd: number
  alphaAmount: number
  alphaPct: number | null
  netContribution: number
  actualGain: number
  parallelGain: number
  points: ParallelComparisonPoint[]
}

function latestPriceOnOrBefore(
  prices: BenchmarkPricePoint[],
  date: string,
  cursor: { idx: number },
): number | null {
  while (cursor.idx + 1 < prices.length && prices[cursor.idx + 1].date <= date) {
    cursor.idx += 1
  }
  const hit = prices[cursor.idx]
  if (!hit || hit.date > date || hit.close <= 0) return null
  return hit.close
}

export function simulateParallelUniverse(
  portfolio: PortfolioUniversePoint[],
  benchmark: BenchmarkPricePoint[],
): ParallelUniverseResult | null {
  if (portfolio.length < 2 || benchmark.length < 2) return null

  const sortedPort = [...portfolio].sort((a, b) => a.date.localeCompare(b.date))
  const sortedBench = [...benchmark]
    .filter((p) => Number.isFinite(p.close) && p.close > 0)
    .sort((a, b) => a.date.localeCompare(b.date))
  if (sortedBench.length < 2) return null

  const firstBenchDate = sortedBench[0].date
  const aligned = sortedPort.filter((p) => p.date >= firstBenchDate && p.investable > 0)
  if (aligned.length < 2) return null

  const cursor = { idx: 0 }
  const startPrice = latestPriceOnOrBefore(sortedBench, aligned[0].date, cursor)
  if (startPrice == null) return null

  let units = aligned[0].investable / startPrice
  let prevContrib = aligned[0].contributions
  const points: ParallelComparisonPoint[] = [
    {
      date: aligned[0].date,
      actual: Math.round(aligned[0].investable),
      parallel: Math.round(aligned[0].investable),
      diff: 0,
    },
  ]

  for (let i = 1; i < aligned.length; i++) {
    const pt = aligned[i]
    const price = latestPriceOnOrBefore(sortedBench, pt.date, cursor)
    if (price == null) continue
    const flow = pt.contributions - prevContrib
    prevContrib = pt.contributions
    units = Math.max(0, units + flow / price)
    const parallelVal = units * price
    points.push({
      date: pt.date,
      actual: Math.round(pt.investable),
      parallel: Math.round(parallelVal),
      diff: Math.round(pt.investable - parallelVal),
    })
  }

  if (points.length < 2) return null
  const first = aligned[0]
  const last = aligned[aligned.length - 1]
  const lastPt = points[points.length - 1]
  const netContribution = last.contributions - first.contributions
  const actualEnd = last.investable
  const parallelEnd = lastPt.parallel
  const alphaAmount = actualEnd - parallelEnd
  const alphaPct = parallelEnd > 0 ? alphaAmount / parallelEnd : null

  return {
    startDate: first.date,
    endDate: last.date,
    actualStart: first.investable,
    actualEnd,
    parallelEnd,
    alphaAmount,
    alphaPct,
    netContribution,
    actualGain: actualEnd - first.investable - netContribution,
    parallelGain: parallelEnd - first.investable - netContribution,
    points,
  }
}
