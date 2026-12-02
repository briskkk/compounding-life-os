import { NextRequest } from 'next/server'
import { expect, it, vi } from 'vitest'
import { GET } from '@/app/api/intraday/route'
import { fundEstimateMinuteSeries } from '@/lib/market/fund-engine'

const { archive } = vi.hoisted(() => ({ archive: vi.fn().mockResolvedValue(null) }))

vi.mock('@/lib/db', () => ({ prisma: { fundEstimate: { upsert: archive } } }))
vi.mock('@/lib/session', () => ({ getSession: async () => ({ familyId: 'family', role: 'VIEWER' }) }))
vi.mock('@/lib/scoped', () => ({ scopedDb: () => ({ asset: { findMany: async () => [{ symbol: '005094' }] } }) }))
vi.mock('@/lib/market/intraday', () => ({ intradaySeriesBatch: async () => new Map() }))
vi.mock('@/lib/market/eastmoney-fund', () => ({ shouldUseOfficialNav: () => false }))
vi.mock('@/lib/market/fund-holdings', () => ({ latestNav: async () => ({ date: new Date('2026-12-01T00:00:00Z') }) }))
vi.mock('@/lib/market/fund-engine', () => ({ fundEstimateMinuteSeries: vi.fn() }))

it('归档同一个分时点的净值与涨幅，以行情分钟去重', async () => {
  const baseNavDate = new Date('2026-12-01T00:00:00Z')
  const marketAsOf = new Date('2026-12-02T07:00:00Z')
  const point = { t: marketAsOf.getTime(), price: 5.2 }
  vi.mocked(fundEstimateMinuteSeries).mockResolvedValue({
    points: [point],
    prevClose: 5,
    baseNavDate,
    confidencePct: 65,
  })

  const res = await GET(new NextRequest('http://localhost/api/intraday?symbols=005094'))
  expect((await res.json()).series['005094'].points).toEqual([point])
  expect(archive).toHaveBeenCalledOnce()
  const mutation = archive.mock.calls[0][0]
  expect(mutation.where.symbol_marketAsOf_closeSample).toEqual({ symbol: '005094', marketAsOf, closeSample: false })
  expect(mutation.create).toMatchObject({ marketAsOf, baseNavDate, estimatedNav: 5.2, confidence: 0.65 })
  expect(mutation.create.estimateReturn).toBeCloseTo(0.04)
})
