import path from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'

vi.mock('@/lib/db', async () => {
  const { PrismaClient } = await import('@prisma/client')
  return { prisma: new PrismaClient({ datasourceUrl: `file:${path.resolve('prisma/test.db')}` }) }
})

it('查月底日格时，返回北京次日凌晨的美股成交和联动现金腿', async () => {
  const family = await prisma.familySpace.create({ data: { name: '跨月日历' } })
  const familyId = family.id
  vi.mocked(getSession).mockResolvedValue({ familyId, memberId: 'viewer', memberName: '只读测试', role: 'VIEWER', userId: 'viewer' })
  try {
    const account = await prisma.account.create({ data: { familyId, name: '券商', type: 'BROKERAGE' } })
    const stock = await prisma.asset.create({ data: { familyId, name: '美股', symbol: 'USAAPL', cls: 'STOCK', currency: 'USD' } })
    const cashAsset = await prisma.asset.create({ data: { familyId, name: '美元', symbol: 'CASH-USD', cls: 'CASH', currency: 'USD' } })
    const occurredAt = new Date('2025-02-01T02:00:00+08:00')
    const common = { familyId, accountId: account.id, occurredAt }
    const buy = await prisma.transaction.create({
      data: { ...common, assetId: stock.id, type: 'BUY', amount: 100, price: 100, quantity: 1 },
    })
    const leg = await prisma.transaction.create({
      data: { ...common, assetId: cashAsset.id, type: 'WITHDRAW', amount: 100, internal: true, settleOfId: buy.id },
    })
    const deposit = await prisma.transaction.create({
      data: { ...common, assetId: cashAsset.id, type: 'DEPOSIT', amount: 10 },
    })
    const january = await getCalendarDayTransactions('2025-01-31')
    const february = await getCalendarDayTransactions('2025-02-01')
    expect(january.ok && january.txs.map(({ id }) => id).sort()).toEqual([buy.id, leg.id].sort())
    expect(february.ok && february.txs.map(({ id }) => id)).toEqual([deposit.id])
    expect(await getCalendarDayTransactions('2025-02-30')).toMatchObject({ ok: false })
  } finally {
    await prisma.familySpace.delete({ where: { id: familyId } })
  }
})
vi.mock('@/lib/session', () => ({ getSession: vi.fn() }))

import { getCalendarDayTransactions } from '@/lib/calendar-actions'
import { filterReturnsDayTransactions } from '@/lib/engine/returns-calendar'
import { prisma } from '@/lib/db'
import { getSession } from '@/lib/session'

afterAll(() => prisma.$disconnect())

it('日历流水可按组合成员过滤，保留全组合明细和家庭隔离', async () => {
  const own = await prisma.familySpace.create({ data: { name: '日历测试甲家' } })
  const other = await prisma.familySpace.create({ data: { name: '日历测试乙家' } })
  vi.mocked(getSession).mockResolvedValue({
    familyId: own.id, memberId: 'viewer', memberName: '只读测试', role: 'VIEWER', userId: 'viewer',
  })

  async function addTrade(familyId: string, name: string, symbol: string) {
    const account = await prisma.account.create({ data: { familyId, name: `${name}账户`, type: 'BROKERAGE' } })
    const asset = await prisma.asset.create({ data: { familyId, name, symbol, cls: 'ETF' } })
    await prisma.transaction.create({
      data: {
        familyId, accountId: account.id, assetId: asset.id, type: 'BUY',
        occurredAt: new Date('2026-05-08T00:05:00+08:00'), amount: 100, price: 1, quantity: 100,
      },
    })
    return asset.id
  }

  try {
    const selected = await addTrade(own.id, '宽基基金', 'TEST-CAL-ONE')
    await addTrade(own.id, '卫星基金', 'TEST-CAL-TWO')
    const foreign = await addTrade(other.id, '另一个家庭基金', 'TEST-CAL-OTHER')
    const assets = async (ids?: string[]) => {
      const result = await getCalendarDayTransactions('2026-05-08', ids)
      if (!result.ok) throw new Error(result.error)
      return result.txs.map((tx) => tx.assetName).sort()
    }
    expect(await assets([selected, foreign])).toEqual(['宽基基金'])
    expect(await assets([])).toEqual([])
    expect(await assets()).toEqual(['卫星基金', '宽基基金'])
  } finally {
    await prisma.familySpace.deleteMany({ where: { id: { in: [own.id, other.id] } } })
  }
})

it('收益历史当日流水隐藏人民币现金存入与取出，保留买卖及其他币种流水', () => {
  const rows = [
    { id: '1', assetClass: 'ETF', currency: 'CNY', type: 'BUY' },
    { id: '2', assetClass: 'CASH', currency: 'CNY', type: 'WITHDRAW' },
    { id: '3', assetClass: 'ETF', currency: 'CNY', type: 'SELL' },
    { id: '4', assetClass: 'CASH', currency: 'CNY', type: 'DEPOSIT' },
    { id: '5', assetClass: 'CASH', currency: 'CNY', type: 'INTEREST' },
    { id: '6', assetClass: 'CASH', currency: 'USD', type: 'DEPOSIT' },
  ]
  expect(filterReturnsDayTransactions(rows).map((row) => row.id)).toEqual(['1', '3', '5', '6'])
})
