import { expect, test } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import path from 'node:path'

const db = new PrismaClient({ datasourceUrl: `file:${path.resolve('prisma/e2e.db')}` })
test.afterAll(() => db.$disconnect())

test('撤销研究功能后，导航和搜索无入口，旧页面与读写接口不可用', async ({ page }) => {
  await page.goto('/positions')
  await expect(page.getByRole('link', { name: /组合穿透/ })).toHaveCount(0)
  await page.goto('/review')
  await expect(page.getByRole('link', { name: /策略实验室/ })).toHaveCount(0)
  await page.getByRole('button', { name: '打开页面搜索' }).click()
  const dialog = page.getByRole('dialog', { name: '页面搜索' })
  for (const name of ['组合穿透', '策略实验室']) {
    await page.getByLabel('搜索页面').fill(name)
    await expect(dialog.getByRole('option')).toHaveCount(0)
  }
  for (const url of ['/positions/exposure', '/review/experiments', '/api/research/disclosures', '/api/research/experiments']) {
    expect((await page.request.get(url)).status()).toBe(404)
  }
  for (const url of ['/api/research/disclosures', '/api/research/experiments']) {
    expect((await page.request.post(url, { data: {} })).status()).toBe(404)
  }
})

test('资产详情不再展示产品持仓与公告，资料接口仍拒绝跨家庭访问', async ({ page }) => {
  const member = await db.member.findFirstOrThrow({ where: { user: { email: 'e2e@test.local' } } })
  const asset = await db.asset.findFirstOrThrow({ where: { familyId: member.familyId, cls: 'FUND' } })
  const before = await db.transaction.count({ where: { familyId: member.familyId } })
  await page.goto(`/positions/${asset.id}`)
  await expect(page.getByRole('heading', { name: '产品持仓与公告' })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: '盘中估值' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '刷新产品资料' })).toHaveCount(0)
  await expect(page.locator('.product-information-shell, .product-information-table')).toHaveCount(0)
  expect(await db.transaction.count({ where: { familyId: member.familyId } })).toBe(before)
  const foreign = await db.familySpace.create({ data: { name: '产品资料隔离测试' } })
  try {
    const other = await db.asset.create({ data: { familyId: foreign.id, symbol: '999900', name: '其它家庭测试资产', cls: 'FUND' } })
    expect((await page.request.get(`/api/positions/${other.id}/information`)).status()).toBe(404)
  } finally { await db.familySpace.delete({ where: { id: foreign.id } }) }
})
