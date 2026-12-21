import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrismaClient } from '@prisma/client'

vi.mock('@/lib/market/fund-holdings', () => ({
  fetchRecentMobileNavSeries: vi.fn(),
  fetchNavSeries: vi.fn(),
}))

import { fetchNavSeries, fetchRecentMobileNavSeries } from '@/lib/market/fund-holdings'
import { exactFundNavBar, fundNavDayRange, fundNavQuoteOnDate } from '@/lib/market/fund-nav'

function mockDb(stored: { date: Date; close: number; source: string } | null = null) {
  const findFirst = vi.fn().mockResolvedValue(stored)
  const upsert = vi.fn().mockResolvedValue(undefined)
  return {
    db: { priceBar: { findFirst, upsert } } as unknown as PrismaClient,
    findFirst,
    upsert,
  }
}

describe('基金确认日净值', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('精确选择确认日，不把次日净值当作历史成交净值', () => {
    const bars = [
      { date: new Date('2026-08-20T00:00:00+08:00'), close: 1.3981 },
      { date: new Date('2026-08-21T00:00:00+08:00'), close: 1.3976 },
    ]

    expect(exactFundNavBar(bars, '2026-08-20')?.close).toBe(1.3981)
    expect(exactFundNavBar(bars, '2026-08-22')).toBeNull()
  })

  it('按北京时间构造完整确认日区间，并拒绝无效日期', () => {
    const range = fundNavDayRange('2026-08-20')
    expect(range?.from.toISOString()).toBe('2026-08-19T16:00:00.000Z')
    expect(range?.to.toISOString()).toBe('2026-08-20T16:00:00.000Z')
    expect(fundNavDayRange('2026-02-30')).toBeNull()
    expect(fundNavDayRange('2026/08/20')).toBeNull()
  })

  it('未落库时优先读取移动端近期官方净值并落库，不因 pingzhongdata 滞后失败', async () => {
    const { db, findFirst, upsert } = mockDb(null)
    const navDate = new Date('2026-12-18T00:00:00+08:00')
    vi.mocked(fetchRecentMobileNavSeries).mockResolvedValue([
      { date: navDate, close: 2.1434 },
      { date: new Date('2026-12-17T00:00:00+08:00'), close: 2.1137 },
    ])

    const quote = await fundNavQuoteOnDate(db, '021000', '2026-12-18')

    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ symbol: '021000', source: 'EASTMONEY-FUND' }),
    }))
    expect(fetchRecentMobileNavSeries).toHaveBeenCalledWith('021000')
    expect(fetchNavSeries).not.toHaveBeenCalled()
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: { symbol: '021000', date: navDate, close: 2.1434, source: 'EASTMONEY-FUND' },
    }))
    expect(quote).toMatchObject({
      symbol: '021000',
      price: 2.1434,
      tradingDate: '2026-12-18',
      source: 'EASTMONEY-FUND',
      kind: 'OFFICIAL_NAV',
    })
  })

  it('近期移动端列表未覆盖较早历史日期或失败时回落 pingzhongdata', async () => {
    const { db } = mockDb(null)
    vi.mocked(fetchRecentMobileNavSeries).mockRejectedValue(new Error('timeout'))
    const historicalDate = new Date('2026-08-20T00:00:00+08:00')
    vi.mocked(fetchNavSeries).mockResolvedValue([
      { x: historicalDate.getTime(), y: 1.3981, equityReturn: 0.5 },
    ])

    const quote = await fundNavQuoteOnDate(db, '021000', '2026-08-20')

    expect(fetchNavSeries).toHaveBeenCalledWith('021000')
    expect(quote).toMatchObject({ price: 1.3981, tradingDate: '2026-08-20', source: 'EASTMONEY-FUND', kind: 'OFFICIAL_NAV' })
  })
})
