import path from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'

vi.mock('@/lib/db', async () => {
  const { PrismaClient } = await import('@prisma/client')
  return { prisma: new PrismaClient({ datasourceUrl: `file:${path.resolve('prisma/test.db')}` }) }
})
vi.mock('@/lib/session', () => ({ getSession: vi.fn() }))

import { getCalendarDayTransactions } from '@/lib/calendar-actions'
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
