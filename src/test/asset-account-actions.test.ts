import path from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/db', async () => {
  const { PrismaClient } = await import('@prisma/client')
  return { prisma: new PrismaClient({ datasourceUrl: `file:${path.resolve('prisma/test.db')}` }) }
})
vi.mock('@/lib/session', () => ({ getSessionOrThrow: vi.fn() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

import { createAccount, createAsset } from '@/lib/actions'
import { prisma } from '@/lib/db'
import { getSessionOrThrow } from '@/lib/session'

afterAll(() => prisma.$disconnect())

describe('账户与资产重复创建校验', () => {
  it('重复登记同代码资产时返回可读中文提示，不透出 Prisma 唯一约束原文', async () => {
    const family = await prisma.familySpace.create({ data: { name: '重复资产测试家' } })
    vi.mocked(getSessionOrThrow).mockResolvedValue({
      familyId: family.id,
      memberId: 'owner',
      memberName: '测试成员',
      role: 'OWNER',
      userId: 'owner',
    })
    try {
      const first = await createAsset({
        symbol: '159501',
        name: '纳指ETF嘉实',
        cls: 'ETF',
        currency: 'CNY',
        manual: false,
        note: null,
      })
      expect(first.ok).toBe(true)

      const duplicate = await createAsset({
        symbol: ' 159501 ',
        name: '纳指ETF嘉实',
        cls: 'ETF',
        currency: 'CNY',
        manual: false,
        note: null,
      })
      expect(duplicate).toEqual({
        ok: false,
        error: '代码 159501 已登记为“纳指ETF嘉实”，无需重复登记',
      })
    } finally {
      await prisma.familySpace.delete({ where: { id: family.id } })
    }
  })

  it('重复创建同名账户时返回可读中文提示', async () => {
    const family = await prisma.familySpace.create({ data: { name: '重复账户测试家' } })
    vi.mocked(getSessionOrThrow).mockResolvedValue({
      familyId: family.id,
      memberId: 'owner',
      memberName: '测试成员',
      role: 'OWNER',
      userId: 'owner',
    })
    try {
      const first = await createAccount({
        name: '招商证券',
        type: 'BROKERAGE',
        currency: 'CNY',
        institution: null,
        note: null,
      })
      expect(first.ok).toBe(true)

      const duplicate = await createAccount({
        name: '招商证券',
        type: 'BROKERAGE',
        currency: 'CNY',
        institution: null,
        note: null,
      })
      expect(duplicate).toEqual({
        ok: false,
        error: '账户“招商证券”已存在，无需重复创建',
      })
    } finally {
      await prisma.familySpace.delete({ where: { id: family.id } })
    }
  })
})
