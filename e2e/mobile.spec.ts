import { test, expect, type Page, type Locator } from '@playwright/test'

const PHONE_WIDTHS = [360, 375, 390, 430]

async function expectContained(page: Page, elements: Locator) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), { timeout: 2_000 }).toBe(true)
  const clipped = await elements.evaluateAll((nodes) => nodes.filter((node) => {
    const rect = node.getBoundingClientRect()
    return rect.width > 0 && (rect.left < 0 || rect.right > innerWidth || node.scrollWidth > node.clientWidth + 1)
  }).map((node) => node.textContent))
  expect(clipped).toEqual([])
}

test.describe('手机登录', () => {
  test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true })

  test('账号登录后进入可浏览的家庭总览', async ({ page }) => {
    await page.goto('/login')
    await expectContained(page, page.locator('input, button[type="submit"]'))
    await page.getByLabel('邮箱', { exact: true }).fill('e2e@test.local')
    await page.getByLabel('密码', { exact: true }).fill('e2e-password')
    await page.getByRole('button', { name: '登录', exact: true }).tap()
    await expect(page).toHaveURL(/\/$/)
    await expect(page.getByRole('navigation', { name: '手机常用导航', exact: true })).toBeVisible()
    await expect(page.getByRole('region', { name: '家庭资产摘要', exact: true })).toBeVisible()
  })
})

test('手机总览：双主题完整金额与紧凑首屏', async ({ page }) => {
  await page.goto('/')
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => document.documentElement.dataset.theme = value, theme)
    for (const width of PHONE_WIDTHS) {
      await page.setViewportSize({ width, height: 844 })
      await expectContained(page, page.locator('.overview-balance-card strong'))
      expect((await page.getByRole('heading', { name: '净资产走势', exact: true }).boundingBox())!.y).toBeLessThan(600)
    }
  }
})

test('手机持仓：完整金额、同源排序筛选与可展开估值证据', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/positions')
  const holdings = page.getByLabel('手机持仓明细', { exact: true })
  await expect(holdings).toBeVisible()
  await expect(page.getByRole('region', { name: '持仓明细表', exact: true })).toBeHidden()
  const desktopValues = await page.locator('.positions-table tbody tr td:nth-child(2)').allTextContents()
  const mobileValues = await holdings.locator('.mobile-holding-metrics > div:first-child dd').allTextContents()
  expect(mobileValues).toEqual(desktopValues)
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => document.documentElement.dataset.theme = value, theme)
    for (const width of PHONE_WIDTHS) {
      await page.setViewportSize({ width, height: 844 })
      await expectContained(page, page.locator('.asset-summary-grid strong, .mobile-holding-metrics dd'))
    }
  }
  const first = holdings.locator('li').first()
  await first.locator('summary').click()
  await expect(first.getByText('成本（人民币）', { exact: true })).toBeVisible()
  await expect(first.getByText('估值来源', { exact: true })).toBeVisible()
  await holdings.getByRole('button', { name: '按未实现盈亏排序' }).click()
  await expect(page).toHaveURL(/sort=unrealizedPnl-desc/)
  await page.getByRole('region', { name: '持仓筛选' }).getByRole('link', { name: /^指数与消费/ }).click()
  await expect(page).toHaveURL(/group=/)
  await expect(holdings.locator('li')).toHaveCount(2)
  await expect(holdings.getByRole('link', { name: '沪深300ETF', exact: true })).toBeVisible()
})

test('手机看盘：当日盈亏列表、筛选及常用导航', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/watch')
  const holdings = page.getByLabel('手机实时估值', { exact: true })
  await expect(holdings).toBeVisible()
  for (const width of PHONE_WIDTHS) {
    await page.setViewportSize({ width, height: 844 })
    await expectContained(page, holdings.locator('.mobile-holding-metrics dd'))
    await expectContained(page, page.getByRole('table', { name: '组合明细', exact: true }).locator('td'))
  }
  const groups = page.getByRole('table', { name: '组合明细', exact: true })
  const display = page.getByRole('group', { name: '分组展示方式' })
  await display.getByRole('button', { name: '盈亏条形图' }).click()
  for (const width of PHONE_WIDTHS) {
    await page.setViewportSize({ width, height: 844 })
    await expectContained(page, groups.locator('tbody td'))
  }
  await expect(groups.getByRole('button', { name: '按当日盈亏排序' })).toBeVisible()
  await groups.getByRole('button', { name: '未分组', exact: true }).click()
  await expectContained(page, page.getByRole('table', { name: '当日持仓贡献', exact: true }).locator('td'))
  expect(await page.locator('.strategy-table-scroll').evaluateAll((elements) => elements.every((element) => getComputedStyle(element).maxHeight === 'none'))).toBe(true)
  await holdings.getByRole('group', { name: '看盘排序' }).getByRole('button', { name: /按当日盈亏/ }).click()
  await expect(page).toHaveURL(/sort=dayPnl-desc/)
  await page.getByLabel('搜索标的名称或代码').fill('贵州茅台')
  await expect(holdings.locator('li')).toHaveCount(1)
  await expect(holdings.getByRole('link', { name: '贵州茅台', exact: true })).toBeVisible()
  await holdings.locator('summary').click()
  await expect(holdings.getByText('行情交易日', { exact: true })).toBeVisible()
  const navigation = page.getByRole('navigation', { name: '手机常用导航', exact: true })
  await navigation.getByRole('link', { name: '资产', exact: true }).click()
  await expect(page).toHaveURL(/\/positions$/)
  await expect(navigation.getByRole('link', { name: '资产', exact: true })).toHaveAttribute('aria-current', 'page')
  await page.getByRole('button', { name: '打开导航', exact: true }).click()
  await expect(page.getByRole('navigation', { name: '主导航', exact: true })).toBeVisible()
  await expect(navigation).toBeHidden()
  await page.keyboard.press('Escape')
  const assetsLink = navigation.getByRole('link', { name: '资产', exact: true })
  await assetsLink.focus()
  await page.keyboard.press('Control+K')
  await expect(navigation).toBeHidden()
  await page.keyboard.press('Escape')
  await expect(assetsLink).toBeFocused()
})

test('手机收益历史：紧凑周期、日历约数不重叠且可查看精确收益', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/positions/returns')
  await page.getByLabel('选择收益周期', { exact: true }).selectOption('THIS_MONTH')
  const assetsNav = page.getByRole('navigation', { name: '资产视图' })
  const calendarLink = assetsNav.getByRole('link', { name: '资金日历' })
  const { x, width } = (await calendarLink.boundingBox())!
  expect(x + width).toBeLessThanOrEqual(390)
  const metrics = page.getByLabel('本月收益摘要', { exact: true })
  await expect(metrics).toBeVisible()
  expect((await metrics.boundingBox())!.y).toBeLessThan(600)
  const calendar = page.getByLabel('收益日历', { exact: true })
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => document.documentElement.dataset.theme = value, theme)
    for (const width of PHONE_WIDTHS) {
      await page.setViewportSize({ width, height: 844 })
      await expectContained(page, calendar.locator('.calendar-compact'))
      const overlaps = await calendar.locator('.returns-cal-cell').evaluateAll((cells) => cells.some((cell) => {
        const amount = cell.querySelector('.calendar-compact')?.getBoundingClientRect()
        const bounds = cell.getBoundingClientRect()
        return amount && (amount.left < bounds.left || amount.right > bounds.right + 1)
      }))
      expect(overlaps).toBe(false)
    }
  }
  const day = calendar.locator('button.returns-cal-cell').filter({ has: page.locator('.calendar-compact') }).first()
  const exactAmount = await day.locator('.calendar-exact').textContent()
  await day.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText(exactAmount!, { exact: true })).toBeVisible()
  await expect(dialog.getByText('估值状态', { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: '关闭当日明细' }).click()
  await expect(day).toBeFocused()
  await page.getByLabel('选择收益周期', { exact: true }).selectOption('CUSTOM')
  await expect(page.getByLabel('开始日期', { exact: true })).toBeVisible()
  await page.goto('/positions/returns?month=2026-09')
  await expect(page.getByLabel('选择收益周期', { exact: true })).toHaveValue('MONTH')
  await page.getByLabel('选择收益周期', { exact: true }).selectOption('CUSTOM')
  await expect(page.getByLabel('开始日期', { exact: true })).toHaveValue('2026-09-01')
})
