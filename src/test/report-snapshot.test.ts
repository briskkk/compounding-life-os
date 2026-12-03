import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssetInfo } from '@/lib/engine/types'
import type { LedgerTx } from '@/lib/engine/ledger'
import type { EngineState } from '@/lib/queries'
import type { FamilyCtx } from '@/lib/scoped'

const loadEngineState = vi.hoisted(() => vi.fn())
const loadReportSnapshotMinutes = vi.hoisted(() => vi.fn())
const priceBarFindMany = vi.hoisted(() => vi.fn())
const rateBarFindMany = vi.hoisted(() => vi.fn())

vi.mock('@/lib/db', () => ({
  prisma: { priceBar: { findMany: priceBarFindMany }, rateBar: { findMany: rateBarFindMany } },
}))
vi.mock('@/lib/queries', () => ({ loadEngineState }))
vi.mock('@/lib/services/report-snapshot-minutes', () => ({ loadReportSnapshotMinutes }))

import { loadDesktopReportSnapshot } from '@/lib/services/report-snapshot'

const ctx: FamilyCtx = { familyId: 'fam', memberId: 'mem', memberName: '测试', role: 'OWNER', userId: 'user' }
const cash: AssetInfo = { id: 'cash', name: '现金', symbol: 'CASH-CNY', cls: 'CASH', manual: false, currency: 'CNY' }
const quotedGold: AssetInfo = { id: 'quoted-gold', name: '金条', symbol: 'AU99.99', cls: 'GOLD', manual: true, currency: 'CNY' }
const lumpGold: AssetInfo = { id: 'lump-gold', name: '只记总额的黄金', symbol: 'AU999', cls: 'GOLD', manual: true, currency: 'CNY' }
const jewelry: AssetInfo = { id: 'jewelry', name: '首饰', symbol: 'RING-GOLD', cls: 'GOLD', manual: true, currency: 'CNY' }
const stock: AssetInfo = { id: 'stock', name: '股票', symbol: '600519', cls: 'STOCK', manual: false, currency: 'CNY' }

function tx(asset: AssetInfo, id: string, type: LedgerTx['type'], occurredAt: string, amount: number, options: Partial<LedgerTx> = {}): LedgerTx {
  return {
    id, accountId: 'account', assetId: asset.id, assetClass: asset.cls, currency: asset.currency,
    type, occurredAt: new Date(occurredAt), amount, quantity: null, price: null, fee: 0, ...options,
  }
}

const bars = [
  { symbol: 'AU9999', date: new Date('2026-11-26T00:00:00Z'), close: 400 },
  { symbol: 'AU9999', date: new Date('2026-11-27T00:00:00Z'), close: 410 },
  { symbol: 'AU9999', date: new Date('2026-11-28T00:00:00Z'), close: 420 },
  { symbol: 'AU99.99', date: new Date('2026-11-27T00:00:00Z'), close: 1 },
  { symbol: '600519', date: new Date('2026-11-26T00:00:00Z'), close: 10 },
  { symbol: '600519', date: new Date('2026-11-27T00:00:00Z'), close: 11 },
]

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-30T08:00:00Z'))
  loadEngineState.mockResolvedValue({
    assets: [cash, quotedGold, lumpGold, jewelry, stock],
    ledgerTxs: [
      tx(cash, 'cash', 'DEPOSIT', '2026-09-01T01:00:00Z', 100),
      tx(quotedGold, 'gold-buy', 'BUY', '2026-09-01T02:00:00Z', 4000, { quantity: 10, price: 400 }),
      tx(quotedGold, 'gold-value', 'VALUATION', '2026-09-01T03:00:00Z', 99999),
      tx(jewelry, 'ring-buy', 'BUY', '2026-09-01T04:00:00Z', 5000, { quantity: 1, price: 5000 }),
      tx(jewelry, 'ring-value', 'VALUATION', '2026-09-01T05:00:00Z', 5000),
      tx(lumpGold, 'lump-value', 'VALUATION', '2026-09-01T06:00:00Z', 3000),
      tx(stock, 'stock-buy', 'BUY', '2026-09-01T07:00:00Z', 10, { quantity: 1, price: 10 }),
    ],
    quotes: new Map(),
    currencyRates: { CNY: 1, USD: 7, HKD: 0.9 },
  } as EngineState)
  priceBarFindMany.mockImplementation(async ({ where }: { where: { symbol: { in: string[] }; date: { gte: Date; lt: Date }; source: { not: string } } }) => {
    expect(where.symbol.in).not.toContain('RING-GOLD')
    expect(where.source).toEqual({ not: 'SIMULATED' })
    return bars.filter((bar) => where.symbol.in.includes(bar.symbol) && bar.date >= where.date.gte && bar.date < where.date.lt)
  })
  rateBarFindMany.mockResolvedValue([])
  loadReportSnapshotMinutes.mockImplementation(async (requests: { id: string; symbol: string; days: Set<string> }[]) => {
    const result = new Map<string, Map<string, { t: number; price: number }[]>>()
    for (const request of requests) {
      expect(request.symbol).not.toBe('AU99.99')
      if (request.symbol !== 'AU9999') continue
      result.set(request.id, new Map([...request.days].map((day) => [day, [{ t: Date.parse(`${day}T09:01:00+08:00`), price: 405 }]])))
    }
    return result
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('历史日报快照', () => {
  it('有克数的手动黄金读取 AU9999，且不把手工市值计入期初', async () => {
    const snapshot = await loadDesktopReportSnapshot(ctx, '2026-11-27')
    expect(snapshot.capital).toEqual([
      { amount: 100, currency: 'CNY' },
      { amount: 5000, currency: 'CNY' },
      { amount: 3000, currency: 'CNY' },
    ])
    const gold = snapshot.assets.find((asset) => asset.id === quotedGold.id)
    const listed = snapshot.assets.find((asset) => asset.id === stock.id)
    expect(gold).toMatchObject({
      name: '金条',
      sessions: [{
        day: '2026-11-27', startQty: 10, endQty: 10, previousClose: 400, close: 410, closed: false,
        minutes: [{ t: Date.parse('2026-11-27T09:01:00+08:00'), price: 405 }],
      }],
    })
    expect(listed).toMatchObject({
      sessions: [{ day: '2026-11-27', close: 11, previousClose: 10, closed: false }],
    })
    expect(snapshot.assets.map((asset) => asset.id)).toEqual([quotedGold.id, stock.id])
    expect(priceBarFindMany.mock.calls[0][0].where.symbol.in).toEqual(expect.arrayContaining(['AU9999', '600519']))
    expect(loadReportSnapshotMinutes).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ id: quotedGold.id, symbol: 'AU9999', days: new Set(['2026-11-27']) })]),
      expect.anything(),
      expect.any(Date),
    )
  })

  it('休市日沿用看盘的交易日规则', async () => {
    const holiday = await loadDesktopReportSnapshot(ctx, '2026-10-06')
    expect(holiday.assets.find((asset) => asset.id === quotedGold.id)?.sessions).toEqual([
      expect.objectContaining({ day: '2026-10-06', closed: true, close: null, startQty: 10, endQty: 10 }),
    ])
    const weekend = await loadDesktopReportSnapshot(ctx, '2026-11-28')
    expect(weekend.assets.find((asset) => asset.id === quotedGold.id)?.sessions).toEqual([
      expect.objectContaining({
        day: '2026-11-28', closed: true, previousClose: 410, close: 420, startQty: 10,
        minutes: [{ t: Date.parse('2026-11-28T09:01:00+08:00'), price: 405 }],
      }),
    ])
  })

  it('当天买回后又卖光的黄金仍保留场次', async () => {
    loadEngineState.mockResolvedValue({
      assets: [quotedGold],
      ledgerTxs: [
        tx(quotedGold, 'open', 'BUY', '2026-11-27T02:00:00Z', 800, { quantity: 2, price: 400 }),
        tx(quotedGold, 'flat', 'SELL', '2026-11-27T06:00:00Z', 820, { quantity: 2, price: 410 }),
      ],
      quotes: new Map(),
      currencyRates: { CNY: 1, USD: 7, HKD: 0.9 },
    } as EngineState)
    const snapshot = await loadDesktopReportSnapshot(ctx, '2026-11-27')
    expect(snapshot.capital).toEqual([])
    expect(snapshot.assets).toEqual([
      expect.objectContaining({
        id: quotedGold.id,
        sessions: [expect.objectContaining({
          day: '2026-11-27', startQty: 0, endQty: 0, close: 410, previousClose: 400, closed: false,
          trades: [expect.objectContaining({ type: 'BUY' }), expect.objectContaining({ type: 'SELL' })],
        })],
      }),
    ])
  })
})
