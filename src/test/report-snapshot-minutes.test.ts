import { afterEach, expect, test, vi } from 'vitest'
import { recentExchangeMinutes } from '@/lib/market/intraday'

afterEach(() => vi.unstubAllGlobals())

test('腾讯多天分时只取精确请求的交易日', async () => {
  const mockFetch = vi.fn().mockResolvedValue(Response.json({ data: { sh510300: { data: [
    { date: '20261130', data: ['0930 4.8'] },
    { date: '20261127', data: ['0930 4.1', '0931 4.2'] },
  ] } } }))
  vi.stubGlobal('fetch', mockFetch)

  expect(await recentExchangeMinutes('510300', new Set(['2026-11-27']))).toEqual([
    { t: Date.parse('2026-11-27T09:30:00+08:00'), price: 4.1 },
    { t: Date.parse('2026-11-27T09:31:00+08:00'), price: 4.2 },
  ])
  expect(mockFetch).toHaveBeenCalledTimes(1)
})

test('美股跨北京午夜仍归在美东交易日', async () => {
  const target = Date.parse('2026-11-28T01:15:00+08:00')
  const other = Date.parse('2026-11-27T01:15:00+08:00')
  const mockFetch = vi.fn().mockResolvedValue(Response.json({ chart: { result: [{
    meta: { currency: 'USD' },
    timestamp: [other / 1000, target / 1000], indicators: { quote: [{ close: [250, 255] }] },
  }] } }))
  vi.stubGlobal('fetch', mockFetch)

  expect(await recentExchangeMinutes('USQQQM', new Set(['2026-11-27']))).toEqual([{ t: target, price: 255 }])
  expect(mockFetch.mock.calls[0][0]).toContain('interval=1m&range=5d')
})

test('外盘备用源按交易所时区解析并去掉半日交易后的重复占位', async () => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string) => {
    if (url.includes('finance.yahoo.com')) return Response.json({ chart: { result: [] } })
    return Response.json({ data: { 'usQQQM.OQ': { data: {
      date: '20261127', data: ['0930 265.30 231133', '1300 268.05 3410249', '1301 268.05 3614001', '1600 268.05 3614001'],
    } } } })
  }))

  expect(await recentExchangeMinutes('USQQQM', new Set(['2026-11-27']))).toEqual([
    { t: Date.parse('2026-11-27T22:30:00+08:00'), price: 265.3 },
    { t: Date.parse('2026-11-28T02:00:00+08:00'), price: 268.05 },
    { t: Date.parse('2026-11-28T02:01:00+08:00'), price: 268.05 },
  ])
  expect(await recentExchangeMinutes('USQQQM', new Set(['2026-11-26']))).toEqual([])
})
