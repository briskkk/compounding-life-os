import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { prisma } from '@/lib/db'
import { calibratedConfidencePct, calibrationSamplesForConfidence, summarizeCalibration } from '@/lib/engine/fund-calibrate'
import { calibrateFundCloseSamples, collectFundCloseSample } from '@/lib/market/fund-close-samples'
import { fetchNavSeries, fundProfile, latestNav } from '@/lib/market/fund-holdings'
import { tencentQuoteMany } from '@/lib/market/tencent'

vi.mock('@/lib/db', async () => {
  const { PrismaClient } = await import('@prisma/client')
  return { prisma: new PrismaClient({ datasourceUrl: `file:${path.resolve('prisma/test.db')}` }) }
})
vi.mock('@/lib/market/fund-engine', () => ({ residualIndexFor: async () => 'sh000300' }))
vi.mock('@/lib/market/fund-holdings', async (original) => ({
  ...await original<typeof import('@/lib/market/fund-holdings')>(),
  latestNav: vi.fn(),
  fundProfile: vi.fn(),
  fetchNavSeries: vi.fn(),
}))
vi.mock('@/lib/market/tencent', () => ({ tencentQuoteMany: vi.fn() }))

const symbol = '999991'
const now = new Date('2026-12-02T08:30:00Z')
const baseDate = new Date('2026-12-01T00:00:00Z')
const officialDay = new Date('2026-12-02T00:00:00Z')
const closeAt = new Date('2026-12-02T07:00:00Z')
const profile = {
  holdings: [{ code: '600519', name: '重仓股', weightPct: 20 }],
  equityRatioPct: 80,
  etfCode: null,
  etfName: null,
  reportDate: '2026-09-30',
}

function quote(changePct: number, exchangeTime = '20261202151500') {
  return { price: 100 * (1 + changePct), prevClose: 100, changePct, exchangeTime }
}

describe('基金收盘估值样本', () => {
  beforeEach(async () => {
    await prisma.fundEstimate.deleteMany({ where: { symbol } })
    await prisma.fundCalibration.deleteMany({ where: { symbol } })
    vi.clearAllMocks()
    vi.mocked(fundProfile).mockResolvedValue(profile)
    vi.mocked(latestNav).mockResolvedValue({ nav: 5, date: baseDate, equityReturn: 0 })
    vi.mocked(tencentQuoteMany).mockResolvedValue(new Map([
      ['sh600519', quote(0.02)],
      ['sh000300', quote(0.01)],
    ]))
  })

  afterAll(() => prisma.$disconnect())

  it('没有页面分时且覆盖率低于展示门槛时仍采集，并发重复执行只保存一条', async () => {
    expect(await Promise.all([
      collectFundCloseSample(symbol, '境内混合基金', now),
      collectFundCloseSample(symbol, '境内混合基金', now),
    ])).toEqual([true, true])

    const rows = await prisma.fundEstimate.findMany({ where: { symbol } })
    expect(rows).toHaveLength(1)
    const [row] = rows
    expect(row).toMatchObject({ marketAsOf: closeAt, baseNavDate: baseDate, confidence: 0.25, closeSample: true })
    expect(Number(row.estimatedNav)).toBeCloseTo(5.05)
    expect(row.estimateReturn).toBeCloseTo(Number(row.estimatedNav) / 5 - 1)
    expect(JSON.parse(row.detail!).quotedAt['600519']).toBe('2026-12-02T07:15:00.000Z')
  })

  it.each(['20261201151500', '20261202145959', '20261202170000'])('拒绝其他交易日、盘中或未来报价 %s', async (exchangeTime) => {
    vi.mocked(tencentQuoteMany).mockResolvedValue(new Map([
      ['sh600519', quote(0.02, exchangeTime)],
      ['sh000300', quote(0.01)],
    ]))
    await expect(collectFundCloseSample(symbol, '境内混合基金', now)).resolves.toBe(false)
    expect(await prisma.fundEstimate.count({ where: { symbol } })).toBe(0)
  })

  it('对跨市场、休市和基准净值缺日的基金保留缺口', async () => {
    const holiday = new Date('2026-10-02T08:30:00Z')
    await expect(collectFundCloseSample(symbol, '境内混合基金', holiday)).resolves.toBe(false)
    await expect(collectFundCloseSample(symbol, '海外基金(QDII)', now)).resolves.toBe(false)
    vi.mocked(latestNav).mockResolvedValue({ nav: 5, date: new Date('2026-11-30T00:00:00Z'), equityReturn: 0 })
    await expect(collectFundCloseSample(symbol, '境内混合基金', now)).resolves.toBe(false)
    expect(tencentQuoteMany).not.toHaveBeenCalled()
  })

  it('正式净值到达后按同一场次配对，跳过旧分时及基准日不匹配的收盘样本', async () => {
    const beijingMidnight = (date: Date) => date.getTime() - 8 * 60 * 60_000
    vi.mocked(fetchNavSeries).mockResolvedValue([
      { x: beijingMidnight(baseDate), y: 5, equityReturn: 0 },
      { x: beijingMidnight(officialDay), y: 5.1, equityReturn: 2 },
    ])
    expect(await collectFundCloseSample(symbol, '境内混合基金', now)).toBe(true)
    await prisma.fundEstimate.createMany({ data: [
      { symbol, estimateReturn: 0.99, estimatedNav: 9.95, confidence: 0.9 },
      { symbol, estimateReturn: 0.99, estimatedNav: 9.95, confidence: 0.9, closeSample: true,
        marketAsOf: new Date('2026-12-01T07:00:00Z'), baseNavDate: new Date('2026-11-29T00:00:00Z') },
    ] })
    await expect(calibrateFundCloseSamples(symbol, now)).resolves.toBe(1)
    await expect(calibrateFundCloseSamples(symbol, now)).resolves.toBe(1)
    const rows = await prisma.fundCalibration.findMany({ where: { symbol } })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ date: officialDay, sampleAsOf: closeAt, officialReturn: 0.02 })
    expect(rows[0].estReturn).toBeCloseTo(0.01)
    expect(rows[0].error).toBeCloseTo(-0.01)
  })

  it('累计五个验证日后替换旧校准，过渡期继续使用原来的评分', () => {
    const legacy = Array.from({ length: 5 }, () => ({ sampleAsOf: null, error: 0.03 }))
    const verified = Array.from({ length: 5 }, (_, index) => ({ sampleAsOf: new Date(closeAt.getTime() - index * 86_400_000), error: 0.005 }))
    const score = (rows: { sampleAsOf: Date | null; error: number }[]) => calibratedConfidencePct(67, summarizeCalibration(
      calibrationSamplesForConfidence(rows).map((row) => ({ ...row, date: '', estReturn: row.error, officialReturn: 0 })),
    )).confidencePct
    expect(score([...legacy, ...verified.slice(0, 4)])).toBeLessThan(30)
    expect(score([...legacy, ...verified])).toBeGreaterThan(50)
  })
})
