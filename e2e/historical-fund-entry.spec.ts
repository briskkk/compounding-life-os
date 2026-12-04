import { test, expect } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import path from 'node:path'

const db = new PrismaClient({ datasourceUrl: `file:${path.resolve('prisma/e2e.db')}` })

test.afterAll(async () => { await db.$disconnect() })

test('场外基金按份额登记赎回，按平台确认的实际到账和费用结算', async ({ page }) => {
  test.setTimeout(120_000)
  page.setDefaultTimeout(10_000)
  const note = 'E2E 按份额登记赎回'
  let priceBarId: string | undefined
  try {
    const openRedemption = async (path: string) => {
      await page.goto(path)
      const form = page.locator('#new-entry form')
      await form.locator('select[name="accountId"]').selectOption({ label: '天天基金' })
      const asset = form.getByRole('combobox', { name: '资产' })
      await asset.fill('110022')
      await page.keyboard.press('Enter')
      await expect(asset).toHaveValue(/110022/)
      await form.getByLabel(/^类型/).selectOption('SELL')
      return form
    }

    const form = await openRedemption('/transactions#new-entry')
    const quantity = form.getByLabel('赎回份额', { exact: true })
    const allShares = form.getByRole('button', { name: '全部可卖份额' })
    const register = form.getByRole('button', { name: '登记赎回' })
    const tradeFields = form.locator('input:is([name="price"], [name="amount"], [name="fee"])')
    const backfill = form.getByRole('checkbox', { name: '补录已成交赎回' })
    await expect(tradeFields).toHaveCount(0)
    await expect(backfill).toHaveCount(0)
    await allShares.click()
    const available = Number(await quantity.inputValue())
    expect(available).toBeGreaterThan(12.5)
    await quantity.fill(String(available + 1))
    await expect(register).toBeDisabled()

    await form.locator('input[name="occurredAt"]').fill('2026-10-26')
    await backfill.check()
    await expect(tradeFields).toHaveCount(3)
    await backfill.uncheck()
    await expect(tradeFields).toHaveCount(0)
    await quantity.fill('12.5')
    await form.locator('input[name="note"]').fill(note)
    await register.click()
    await expect(page.getByTestId('write-flash')).toContainText('赎回已登记')
    const pending = await db.transaction.findFirstOrThrow({ where: { note, voidedAt: null }, include: { asset: true } })
    expect(pending).toMatchObject({ type: 'SELL', navSource: 'PENDING', price: null })
    expect(Number(pending.quantity)).toBe(12.5)
    expect(Number(pending.amount)).toBe(0)
    expect(await db.transaction.count({ where: { settleOfId: pending.id } })).toBe(0)

    await openRedemption('/transactions?type=SELL#new-entry')
    await allShares.click()
    expect(Number(await quantity.inputValue())).toBeCloseTo(available - 12.5, 6)

    const bar = await db.priceBar.create({
      data: { symbol: pending.asset.symbol, date: new Date('2026-10-26T15:59:00Z'), close: 2.5, source: 'EASTMONEY-FUND' },
    })
    priceBarId = bar.id
    const row = page.locator('tbody tr').filter({ hasText: note })
    await expect(row.getByTestId('transaction-amount')).toHaveText('—')
    await row.getByRole('link', { name: '核对净值' }).click()
    const card = page.locator(`[data-transaction-id="${pending.id}"]`)
    await card.getByRole('button', { name: '读取官方净值并核对' }).click()
    const fee = card.getByLabel('平台赎回手续费')
    const netAmount = card.getByLabel('实际到账金额')
    const confirm = card.getByRole('button', { name: '确认赎回并入账' })
    await expect(netAmount).toHaveValue('31.25')
    await fee.fill('0.25')
    await expect(netAmount).toHaveValue('31.00')
    await netAmount.fill('')
    await expect(confirm).toBeDisabled()
    await netAmount.fill('-1')
    await expect(confirm).toBeDisabled()
    await netAmount.fill('30.87')
    await fee.fill('0.23')
    await expect(netAmount).toHaveValue('30.87')
    await expect(card.getByRole('status')).toContainText('¥30.87')
    await confirm.click()
    await expect(card).toHaveCount(0)

    const confirmed = await db.transaction.findFirstOrThrow({ where: { note: { startsWith: note }, voidedAt: null } })
    expect(confirmed.navSource).toBe('OFFICIAL')
    expect(Number(confirmed.quantity)).toBe(12.5)
    expect(Number(confirmed.price)).toBe(2.5)
    expect(Number(confirmed.amount)).toBe(31.1)
    expect(Number(confirmed.fee)).toBe(0.23)
    const settlement = await db.transaction.findFirstOrThrow({ where: { settleOfId: confirmed.id, voidedAt: null } })
    expect(Number(settlement.amount)).toBe(30.87)
    expect(settlement.occurredAt).toEqual(pending.settlementDate)
  } finally {
    const records = await db.transaction.findMany({ where: { note: { startsWith: note } }, select: { id: true } })
    const ids = records.map(({ id }) => id)
    await db.transaction.deleteMany({ where: { OR: [{ settleOfId: { in: ids } }, { reversalOfId: { in: ids } }] } })
    await db.transaction.deleteMany({ where: { id: { in: ids } } })
    if (priceBarId) await db.priceBar.delete({ where: { id: priceBarId } })
  }
})

for (const timezoneId of ['Asia/Shanghai', 'America/New_York']) {
  test.describe(timezoneId, () => {
    test.use({ timezoneId })

    test('历史基金流水：北京时间当日净值可按份额或金额录入', async ({ page }) => {
      test.setTimeout(120_000)
      const notes = ['E2E 历史基金份额时区回归', 'E2E 历史基金金额时区回归']
      try {
        for (const [index, mode] of ['shares', 'amount'].entries()) {
          await page.goto('/transactions#new-entry')
          const form = page.locator('#new-entry form')
          await form.locator('select[name="accountId"]').selectOption({ label: '天天基金' })
          const asset = form.getByRole('combobox', { name: '资产' })
          await asset.fill('110022')
          await page.keyboard.press('Enter')
          await expect(asset).toHaveValue(/110022/)
          await form.locator('input[name="occurredAt"]').fill('2026-10-26')
          await form.getByRole('button', { name: '15:00 前', exact: true }).click()
          if (mode === 'shares') {
            await form.getByRole('button', { name: '按份额录入' }).click()
            await form.locator('input[name="quantity"]').fill('10')
            await form.locator('input[name="price"]').fill('2')
          } else {
            await form.getByRole('button', { name: '按金额申购' }).click()
            await form.locator('input[name="amount"]').fill('1000')
          }
          await expect(form.getByLabel('基金确认摘要')).toContainText('成交净值日 2026-10-26')
          await form.locator('input[name="note"]').fill(notes[index])
          await form.getByRole('button', { name: '写入账本' }).click()
          await expect(page.getByTestId('write-flash')).toContainText(mode === 'shares' ? '已写入账本' : '申购已写入账本')
          const row = page.locator('tbody tr').filter({ hasText: notes[index] })
          await expect(row.locator('td').first()).toHaveText('2026-10-26')
          const navColumn = await page.getByRole('columnheader', { name: '净值日', exact: true })
            .evaluate((element) => (element as HTMLTableCellElement).cellIndex)
          await expect(row.locator('td').nth(navColumn)).toHaveText('2026-10-26')
          const recorded = await db.transaction.findFirstOrThrow({ where: { note: notes[index], voidedAt: null } })
          expect(recorded.occurredAt.toISOString()).toBe('2026-10-26T04:00:00.000Z')
          expect(recorded.navDate?.toISOString()).toBe('2026-10-25T16:00:00.000Z')
          expect(Number(recorded.amount)).toBe(mode === 'shares' ? 20 : 1000)
          expect(recorded.quantity == null ? null : Number(recorded.quantity)).toBe(mode === 'shares' ? 10 : null)
          if (mode === 'amount') expect(recorded.navSource).toBe('PENDING')
          const cashLeg = await db.transaction.findFirstOrThrow({ where: { settleOfId: recorded.id } })
          expect(Number(cashLeg.amount)).toBe(Number(recorded.amount))
          if (mode === 'amount') {
            await row.getByRole('link', { name: '核对份额' }).click()
            const card = page.locator(`[data-transaction-id="${recorded.id}"]`)
            await expect(card.locator('.fund-confirm-date')).toContainText('2026-10-26')
            await expect(card).toContainText('2026-10-26 下单 · 预计确认 2026-10-27')
            await card.screenshot({ path: test.info().outputPath('historical-fund-dates.png') })
          }
        }
      } finally {
        const records = await db.transaction.findMany({ where: { note: { in: notes } }, select: { id: true } })
        const ids = records.map((record) => record.id)
        await db.transaction.deleteMany({ where: { settleOfId: { in: ids } } })
        await db.transaction.deleteMany({ where: { id: { in: ids } } })
      }
    })
  })
}
