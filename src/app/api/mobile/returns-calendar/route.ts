// GET /api/mobile/returns-calendar?month=YYYY-MM — 与网页版收益日历使用同一交易日账本回放
import { type NextRequest, NextResponse } from 'next/server'
import { apiReadAuthCtx } from '@/lib/services/api-auth'
import { loadEngineState } from '@/lib/queries'
import { loadTradingDayInputs, tradingDayPortfolio } from '@/lib/services/trading-day-performance'
import { loadTradingDayTransactions } from '@/lib/services/trading-day-transactions'
import { allYearTotals, monthDailyPoints, monthRange, yearMonthTotals } from '@/lib/engine/returns-calendar'
import { roundMoney } from '@/lib/engine/ledger'
import { dateKeyAt } from '@/lib/engine/watch-market'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function validMonth(value: string | null): value is string {
  if (!value || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return false
  return value <= dateKeyAt(new Date()).slice(0, 7)
}

export async function GET(req: NextRequest) {
  const auth = await apiReadAuthCtx(req)
  if (!auth.ctx) return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status })
  const month = req.nextUrl.searchParams.get('month')
  if (!validMonth(month)) {
    return NextResponse.json({ ok: false, error: 'month 必须是当前或历史月份 YYYY-MM' }, { status: 400 })
  }

  const now = new Date()
  const { startDate, endDate } = monthRange(month)
  const [state, transactionsByDate] = await Promise.all([
    loadEngineState(auth.ctx),
    loadTradingDayTransactions(auth.ctx, startDate, endDate, now),
  ])
  const series = tradingDayPortfolio(await loadTradingDayInputs(state, now))
  const monthPoints = monthDailyPoints(series, month)
  const days = [...monthPoints.values()]
    .filter((point) => point.dailyAmount != null)
    .map((point) => {
      const gaps = point.valuationGaps ?? []
      const valuationStatus = point.valuationStatus ?? 'LEGACY'
      const hasGap = valuationStatus === 'PARTIAL'
        || gaps.some((gap) => gap.reason !== 'MARKET_CLOSED')
      return {
        date: point.date,
        pnl: roundMoney(point.dailyAmount!),
        pnlPct: point.dailyPct,
        valuationStatus,
        hasGap,
        unsettled: valuationStatus === 'PARTIAL' || valuationStatus === 'NO_UPDATE',
        valuationCoverage: point.valuationCoverage ?? null,
        latestValuationDate: point.latestValuationDate ?? null,
        gaps,
        transactions: transactionsByDate.get(point.date) ?? [],
      }
    })

  const monthPnl = days.length > 0 ? roundMoney(days.reduce((sum, day) => sum + day.pnl, 0)) : null
  const unsettledDates = [...monthPoints.values()]
    .filter((point) => point.valuationStatus === 'PARTIAL' || point.valuationStatus === 'NO_UPDATE')
    .map((point) => ({
      date: point.date,
      valuationStatus: point.valuationStatus,
      hasReturn: point.dailyAmount != null,
    }))
  const year = Number(month.slice(0, 4))
  return NextResponse.json({
    ok: true,
    month,
    dateBasis: 'market',
    days,
    unsettledDates,
    monthSummary: { pnl: monthPnl, observationDays: days.length },
    yearSummary: {
      year,
      months: yearMonthTotals(series, year).map((item) => ({
        month: item.key,
        pnl: item.hasAmount ? roundMoney(item.total) : null,
      })),
      years: allYearTotals(series).map((item) => ({ year: Number(item.key), pnl: roundMoney(item.total) })),
    },
  })
}
