// 历史汇率（RateBar）测试：按日折算、缺失回落、持久化幂等
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { PrismaClient } from '@prisma/client'
import path from 'node:path'
import {
  fxRateAt,
  fxRateAtFactory,
  fxRates,
  fxRatesForCurrencies,
  fxRatesForCurrenciesSWR,
  fxTradingDateKey,
  fxValuation,
  loadFxSeries,
  parseSinaFx,
  persistDailyFx,
  purgeWeekendRateBars,
  resetFxCache,
  type FxSeriesMap,
} from '@/lib/market/fx'

const base = new PrismaClient({ datasourceUrl: `file:${path.resolve('prisma/test.db')}` })

const live = { USDCNY: 7.2, HKDCNY: 0.92 }
const savedProvider = process.env.MARKET_PROVIDER

afterEach(() => {
  if (savedProvider === undefined) delete process.env.MARKET_PROVIDER
  else process.env.MARKET_PROVIDER = savedProvider
  vi.unstubAllGlobals()
  resetFxCache()
})

function seriesOf(rows: { pair: string; date: Date; rate: number }[]): FxSeriesMap {
  const map: FxSeriesMap = new Map()
  for (const r of rows) {
    let s = map.get(r.pair)
    if (!s) {
      s = { times: [], rates: [] }
      map.set(r.pair, s)
    }
    s.times.push(r.date.getTime())
    s.rates.push(r.rate)
  }
  return map
}

describe('fxRateAt（按日汇率）', () => {
  it('当日有 RateBar 时使用当日汇率', () => {
    const series = seriesOf([
      { pair: 'USDCNY', date: new Date('2026-01-01T00:00:00Z'), rate: 7.0 },
      { pair: 'USDCNY', date: new Date('2026-01-02T00:00:00Z'), rate: 7.1 },
    ])
    expect(fxRateAt(series, live, 'USD', new Date('2026-01-02T12:00:00Z'))).toBe(7.1)
  })

  it('缺失日期回落最近可用历史汇率（不晚于该日）', () => {
    const series = seriesOf([
      { pair: 'USDCNY', date: new Date('2026-01-01T00:00:00Z'), rate: 7.0 },
      { pair: 'USDCNY', date: new Date('2026-01-05T00:00:00Z'), rate: 7.3 },
    ])
    // 1 月 3 日无记录 → 回落 1 月 1 日
    expect(fxRateAt(series, live, 'USD', new Date('2026-01-03T00:00:00Z'))).toBe(7.0)
    // 1 月 6 日无记录 → 回落 1 月 5 日
    expect(fxRateAt(series, live, 'USD', new Date('2026-01-06T00:00:00Z'))).toBe(7.3)
  })

  it('早于全部记录时回落实时汇率', () => {
    const series = seriesOf([
      { pair: 'USDCNY', date: new Date('2026-01-05T00:00:00Z'), rate: 7.3 },
    ])
    expect(fxRateAt(series, live, 'USD', new Date('2026-01-01T00:00:00Z'))).toBe(7.2)
  })

  it('CNY / 未知币种恒为 1', () => {
    const series = seriesOf([])
    expect(fxRateAt(series, live, 'CNY', new Date('2026-01-01T00:00:00Z'))).toBe(1)
    expect(fxRateAt(series, live, 'EUR', new Date('2026-01-01T00:00:00Z'))).toBe(1)
  })

  it('HKD 使用 HKDCNY 序列', () => {
    const series = seriesOf([
      { pair: 'HKDCNY', date: new Date('2026-01-01T00:00:00Z'), rate: 0.9 },
    ])
    expect(fxRateAt(series, live, 'HKD', new Date('2026-01-02T00:00:00Z'))).toBe(0.9)
  })
})

describe('persistDailyFx / loadFxSeries（落库）', () => {
  beforeAll(async () => {
    // 清空测试家庭无关的 RateBar（test.db 全局共享）
    await base.rateBar.deleteMany({})
  })

  afterAll(async () => {
    await base.$disconnect()
  })

  it('幂等写入当日汇率，loadFxSeries 可读回', async () => {
    const written = await persistDailyFx(base, {
      USDCNY: 7.15,
      HKDCNY: 0.915,
      source: 'SINA',
      asOf: new Date().toISOString(),
      stale: false,
    })
    expect(written).toBe(2)
    // 同日再次写入应覆盖而非新增
    await persistDailyFx(base, {
      USDCNY: 7.16,
      HKDCNY: 0.916,
      source: 'SINA',
      asOf: new Date().toISOString(),
      stale: false,
    })
    const map = await loadFxSeries(base)
    const usd = map.get('USDCNY')
    expect(usd?.times).toHaveLength(1)
    expect(usd?.rates[0]).toBe(7.16)
  })

  it('实时源失败时回落最后真实汇率，并明确标记陈旧', async () => {
    resetFxCache()
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')))
    try {
      const rates = await fxRates(base)
      expect(rates).toMatchObject({
        USDCNY: 7.16,
        HKDCNY: 0.916,
        source: 'RATE_BAR',
        stale: true,
      })
    } finally {
      vi.unstubAllGlobals()
      resetFxCache()
    }
  })

  it('SSR 立即返回已落库汇率，不等待实时源', async () => {
    resetFxCache()
    const never = new Promise<Response>(() => undefined)
    const fetchSpy = vi.fn().mockReturnValue(never)
    vi.stubGlobal('fetch', fetchSpy)

    const rates = await fxRatesForCurrenciesSWR(base, ['USD'])
    expect(rates).toEqual({ USDCNY: 7.16, HKDCNY: 0.916 })
    expect(fetchSpy).toHaveBeenCalledOnce()
  })

  it('历史回落汇率不会复制成当天的实时汇率记录', async () => {
    const before = await base.rateBar.count()
    const written = await persistDailyFx(base, {
      USDCNY: 7.16,
      HKDCNY: 0.916,
      source: 'RATE_BAR',
      asOf: '2026-08-23T00:00:00.000Z',
      stale: true,
    })
    expect(written).toBe(0)
    expect(await base.rateBar.count()).toBe(before)
  })

  it('仅显式纯模拟模式使用确定性模拟汇率，且不请求外部源', async () => {
    process.env.MARKET_PROVIDER = 'simulated'
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const rates = await fxRates(base)
    expect(rates).toMatchObject({ source: 'SIMULATED', stale: false })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('纯人民币组合不会访问实时或历史汇率源', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const findMany = vi.fn()
    const fakeDb = { rateBar: { findMany } } as unknown as PrismaClient

    expect(await fxRatesForCurrencies(fakeDb, ['CNY', 'CNY'])).toEqual({ USDCNY: 1, HKDCNY: 1 })
    const rateAt = await fxRateAtFactory(fakeDb, ['CNY'])
    expect(rateAt('CNY', new Date())).toBe(1)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(findMany).not.toHaveBeenCalled()
  })

  it('parseSinaFx 解析汇率与报文末尾牌价日期，fxTradingDateKey 将周末归并到周五', () => {
    const parsed = parseSinaFx([
      'var hq_str_fx_susdcny="05:59:58,6.7040,6.7042,6.7030,39.0,6.7069,6.7069,6.7030,6.7030,在岸人民币,0,0,0,新浪,0,0,,2026-12-19";',
      'var hq_str_fx_shkdcny="05:59:55,0.8559,0.8559,0.8556,2.6,0.8556,0.8559,0.8556,0.8559,港元兑人民币,0,0,0,新浪,0,0,,2026-12-19";',
    ].join('\n'))
    expect(parsed).toEqual({
      USDCNY: 6.704,
      HKDCNY: 0.8559,
      quoteDates: { USDCNY: '2026-12-19', HKDCNY: '2026-12-19' },
    })
    expect(fxTradingDateKey('2026-12-18')).toBe('2026-12-18')
    expect(fxTradingDateKey('2026-12-19')).toBe('2026-12-18')
    expect(fxTradingDateKey('2026-12-20')).toBe('2026-12-18')
    expect(fxTradingDateKey('2026-12-21')).toBe('2026-12-21')
  })

  it('persistDailyFx 将周六牌价与周一盘前旧周末牌价统一归并到周五，不写入周末格', async () => {
    await base.rateBar.deleteMany({})
    // 周五盘中写入
    await persistDailyFx(base, {
      USDCNY: 6.706,
      HKDCNY: 0.856,
      source: 'SINA',
      asOf: '2026-12-18T06:00:00.000Z',
      quoteDates: { USDCNY: '2026-12-18', HKDCNY: '2026-12-18' },
      stale: false,
    })
    // 北京周六凌晨纽约尾盘（报文日期 2026-12-19）及周一盘前尚未开盘（仍为 2026-12-19）
    await persistDailyFx(base, {
      USDCNY: 6.704,
      HKDCNY: 0.8559,
      source: 'SINA',
      asOf: '2026-12-20T17:00:00.000Z', // 北京 2026-12-21 01:00
      quoteDates: { USDCNY: '2026-12-19', HKDCNY: '2026-12-19' },
      stale: false,
    })
    const rows = await base.rateBar.findMany({ where: { pair: 'USDCNY' }, orderBy: { date: 'asc' } })
    expect(rows).toHaveLength(1)
    expect(rows[0].date.toISOString().slice(0, 10)).toBe('2026-12-18')
    expect(Number(rows[0].rate)).toBe(6.704)
  })

  it('loadFxSeries 对库内残留周末汇率做周五归并，purgeWeekendRateBars 清理周末记录并保留 ECB 官方周五汇率', async () => {
    await base.rateBar.deleteMany({})
    await base.rateBar.createMany({
      data: [
        // USDCNY：周五 SINA + 周六 SINA → 归并更新周五为周六尾盘值，删周六
        { pair: 'USDCNY', date: new Date('2026-12-17T00:00:00Z'), rate: 6.71, source: 'ECB' },
        { pair: 'USDCNY', date: new Date('2026-12-18T00:00:00Z'), rate: 6.706, source: 'SINA' },
        { pair: 'USDCNY', date: new Date('2026-12-19T00:00:00Z'), rate: 6.704, source: 'SINA' },
        // HKDCNY：周五 ECB + 周六 SINA → 保留周五 ECB，只删周六
        { pair: 'HKDCNY', date: new Date('2026-12-18T00:00:00Z'), rate: 0.8565, source: 'ECB' },
        { pair: 'HKDCNY', date: new Date('2026-12-19T00:00:00Z'), rate: 0.8559, source: 'SINA' },
      ],
    })

    // 清理前，loadFxSeries 读取已不再把 2026-12-19 识别为汇兑变动日
    const seriesBeforePurge = await loadFxSeries(base)
    const { fxChangedAt } = fxValuation(seriesBeforePurge, live)
    expect(fxChangedAt('USD', new Date('2026-12-19T00:00:00Z'))).toBe(false)
    expect(fxChangedAt('USD', new Date('2026-12-18T00:00:00Z'))).toBe(true)

    const result = await purgeWeekendRateBars(base)
    expect(result.purged).toBe(2)
    expect(result.earliestChanged?.toISOString().slice(0, 10)).toBe('2026-12-18')

    const usdRows = await base.rateBar.findMany({ where: { pair: 'USDCNY' }, orderBy: { date: 'asc' } })
    expect(usdRows.map((row) => [row.date.toISOString().slice(0, 10), Number(row.rate), row.source])).toEqual([
      ['2026-12-17', 6.71, 'ECB'],
      ['2026-12-18', 6.704, 'SINA'],
    ])
    const hkdRows = await base.rateBar.findMany({ where: { pair: 'HKDCNY' }, orderBy: { date: 'asc' } })
    expect(hkdRows.map((row) => [row.date.toISOString().slice(0, 10), Number(row.rate), row.source])).toEqual([
      ['2026-12-18', 0.8565, 'ECB'],
    ])
  })
})
