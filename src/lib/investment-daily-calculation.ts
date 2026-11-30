import type { DailyReport, ReportBasis, ReportSnapshot } from './daily-report-contract'
import { buildPortfolioCurve, type CurveHolding, type IntradayPoint, type IntradayTrade } from './engine/intraday'

type Session = ReportSnapshot['assets'][number]['sessions'][number]
type Trade = Session['trades'][number]

const positive = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0
const round = (value: number) => Math.round((value + Number.EPSILON) * 1e6) / 1e6
const dayKey = /^\d{4}-\d{2}-\d{2}$/

function priorDay(date: string) {
  const instant = new Date(`${date}T00:00:00Z`)
  if (!dayKey.test(date) || !Number.isFinite(instant.getTime()) || instant.toISOString().slice(0, 10) !== date) {
    throw new Error('请选择有效日期')
  }
  instant.setUTCDate(instant.getUTCDate() - 1)
  return instant.toISOString().slice(0, 10)
}

function tradeGross(trade: Trade, fund: boolean) {
  if ((fund || trade.pending) && positive(trade.amount)) return trade.amount
  if (positive(trade.quantity) && positive(trade.price)) return trade.quantity * trade.price
  return positive(trade.amount) ? trade.amount : null
}

function sessionPnl(session: Session, rate: number | null | undefined, fund: boolean) {
  if (!positive(rate) || !positive(session.close) || !positive(session.previousClose)
      || session.unpricedEvent) return null
  let flow = 0
  let netQuantity = 0
  const intradayTrades: IntradayTrade[] = []
  for (const trade of session.trades) {
    let quantityDelta = 0
    let cashFlow = 0
    switch (trade.type) {
      case 'BUY':
      case 'SELL': {
        const gross = tradeGross(trade, fund)
        if (!positive(trade.quantity) || gross == null || trade.pending) return null
        const direction = trade.type === 'BUY' ? 1 : -1
        quantityDelta = direction * trade.quantity
        cashFlow = -direction * gross - trade.fee
        break
      }
      case 'DIVIDEND':
      case 'INTEREST':
        cashFlow = trade.amount - trade.fee
        break
      case 'FEE':
        cashFlow = -trade.amount
        break
      default:
        return null
    }
    netQuantity += quantityDelta
    flow += cashFlow
    if (trade.t != null) intradayTrades.push({ t: trade.t, quantityDelta, cashFlowCny: cashFlow * rate })
  }
  if (Math.abs(session.endQty - session.startQty - netQuantity) > 0.00001) return null
  const opening = session.startQty * session.previousClose * rate
  const pnl = round(session.endQty * session.close * rate - opening + flow * rate)
  return {
    pnl, pct: opening > 0 ? round(pnl / opening * 100) : null,
    intradayTrades: intradayTrades.length === session.trades.length ? intradayTrades : null,
  }
}

/** Both attribution methods operate on the same raw snapshot. */
export function calculateReport(snapshot: ReportSnapshot, basis: ReportBasis): DailyReport {
  const { date, syncedAt, assets, capital, rates } = snapshot
  const previous = priorDay(date)
  let openingCapital = 0
  let missingCapital = false
  for (const balance of capital) {
    if (balance.amount === 0) continue
    const rate = rates[balance.currency]
    if (positive(rate)) openingCapital += balance.amount * rate
    else missingCapital = true
  }
  let uncovered = 0
  let unknownOperations = 0
  let covered = 0
  let pnlSum = 0
  const leaders: DailyReport['leaders'] = []
  const curveHoldings: CurveHolding[] = []
  const series = new Map<string, IntradayPoint[]>()
  const operations: Array<DailyReport['operations'][number] & { t: number }> = []
  for (const asset of assets) {
    const rate = rates[asset.currency]
    const sessionDay = basis === 'beijing' && asset.us ? previous : date
    const session = asset.sessions.find((item) => item.day === sessionDay)
    for (const trade of asset.operations) {
      if ((basis === 'market' ? trade.exchangeDay : trade.beijingDay) !== date) continue
      const gross = tradeGross(trade, asset.fund)
      if (!positive(rate) || gross == null) {
        unknownOperations++
        continue
      }
      operations.push({
        name: asset.name, side: trade.type, amount: round(gross * rate), pending: trade.pending, t: trade.t,
      })
    }
    if (!session) continue
    if (session.startQty !== 0) {
      if (positive(session.previousClose) && positive(rate)) {
        openingCapital += session.startQty * session.previousClose * rate
      } else missingCapital = true
    }
    const result = sessionPnl(session, rate, asset.fund)
    if (!result) {
      uncovered++
      continue
    }
    covered++
    pnlSum += result.pnl
    if (result.pnl > 0) leaders.push({ assetId: asset.id, name: asset.name, pnl: result.pnl, pct: result.pct })
    // Official fund trades use their NAV date, so their intraday execution is not observable.
    if (positive(rate) && session.minutes && session.minutes.length >= 2 && result.intradayTrades
        && (!asset.fund || result.intradayTrades.every((trade) => trade.quantityDelta === 0))) {
      const points = [...new Map(session.minutes.map((point) => [point.t, point])).values()].sort((a, b) => a.t - b.t)
      if (points.length < 2) continue
      series.set(asset.id, points)
      curveHoldings.push({
        symbol: asset.id, qty: session.endQty, rateToCny: rate,
        prevClose: session.previousClose, trades: result.intradayTrades,
      })
    }
  }

  const curve = buildPortfolioCurve(curveHoldings, series, 0).map(({ t, pnl }) => ({ t, pnl }))
  const pnl = covered ? round(pnlSum) : null
  const top = leaders.sort((a, b) => b.pnl - a.pnl || a.assetId.localeCompare(b.assetId)).slice(0, 5)
  return {
    date, basis, pnl, uncovered, unknownOperations,
    pct: pnl != null && !missingCapital && openingCapital > 0 ? round(pnl / openingCapital * 100) : null,
    valuation: {
      asOfDate: covered ? date : null, syncedAt, quoteAsOf: null, coveragePct: null,
      status: !covered ? 'UNAVAILABLE' : uncovered || missingCapital ? 'PARTIAL' : 'ESTIMATED',
    },
    leaders: top,
    remainingPnl: pnl == null ? null : round(pnl - top.reduce((sum, asset) => sum + asset.pnl, 0)),
    curve,
    curveStatus: curve.length >= 2 ? 'AVAILABLE' : 'UNAVAILABLE',
    curveCoverage: curve.length >= 2 ? { sampled: curveHoldings.length, eligible: covered } : undefined,
    simulated: false,
    operations: operations.sort((a, b) => a.t - b.t).map(({ t, ...operation }) => operation),
  }
}
