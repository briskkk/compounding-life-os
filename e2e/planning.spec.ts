import { test, expect } from '@playwright/test'

test('数据健康中心展示家庭数据检查队列', async ({ page }) => {
  await page.goto('/health')
  await expect(page.getByRole('heading', { level: 1, name: '数据健康中心' })).toBeVisible()
  await expect(page.getByRole('heading', { name: '待办检查' })).toBeVisible()
  await expect(page.getByRole('heading', { name: '检查依据' })).toBeVisible()
  await expect(page.getByText('审计链', { exact: true }).first()).toBeVisible()
  await expect(page.getByRole('heading', { name: '行情任务中心' })).toBeVisible()
  await expect(page.getByRole('heading', { name: '基金确认闭环' })).toBeVisible()
  const governance = page.getByRole('navigation', { name: '数据治理视图' })
  await expect(governance.getByRole('link', { name: '数据健康' })).toHaveAttribute('aria-current', 'page')
  await expect(governance.getByRole('link', { name: '账户对账' })).toHaveAttribute('href', '/reconciliation')
})

test('账户对账只追加外部凭证，不改写账本余额', async ({ page }) => {
  await page.goto('/reconciliation')
  await expect(page.getByRole('heading', { level: 1, name: '账户对账' })).toBeVisible()
  await expect(page.getByRole('heading', { name: '账户与最近核对凭证' })).toBeVisible()
  await expect(page.getByText(/各凭证日期可能不同/)).toBeVisible()
  const accountName = (await page.locator('tbody tr').first().locator('td').first().locator('strong').textContent())?.trim() ?? ''
  const ledgerBefore = await page.locator('tbody tr').first().locator('td').nth(1).textContent()
  await expect(page.locator('#new-reconciliation')).not.toHaveAttribute('open', '')
  await page.getByRole('link', { name: '新增凭证' }).click()
  await expect(page.locator('#new-reconciliation')).toHaveAttribute('open', '')
  await page.locator('select[name="accountId"]').selectOption({ index: 1 })
  await page.locator('input[name="observedValueCny"]').fill('1')
  await page.locator('input[name="sourceName"]').fill('E2E 券商月结单')
  await page.getByRole('button', { name: '写入核对凭证' }).click()
  await expect(page.getByTestId('write-flash')).toContainText(/已记录差额|核对一致/)
  await expect(page.getByText('E2E 券商月结单').first()).toBeVisible()
  await expect(page.locator('tbody tr').filter({ has: page.getByText(accountName, { exact: true }) }).first().locator('td').nth(1)).toHaveText(ledgerBefore ?? '')
})

test('目标配置以当前权重预填并可保存为观察基准', async ({ page }) => {
  await page.goto('/allocation?view=class')
  await expect(page.getByRole('heading', { level: 1, name: '组合配置目标' })).toBeVisible()
  await expect(page.getByText('合计').last()).toBeVisible()
  await expect(page.getByText('100.0%', { exact: true }).first()).toBeVisible()

  await page.getByRole('button', { name: '保存组合目标' }).click()
  await expect(page.getByText('自定义组合目标已保存')).toBeVisible()
  await expect(page.getByText('目标合计').locator('..').getByText('100.0%')).toBeVisible()
  await page.getByRole('button', { name: '清除组合目标' }).click()
  await expect(page.getByTestId('write-flash')).toContainText('自定义组合目标已清除')
})

test('账户中心不再展示资金计划，定投核对仍可进入', async ({ page }) => {
  await page.goto('/accounts')
  await expect(page.getByRole('heading', { level: 1, name: '账户中心' })).toBeVisible()
  await expect(page.getByRole('heading', { name: '资金计划' })).toHaveCount(0)
  await expect(page.getByText('暂无资金计划')).toHaveCount(0)
  await expect(page.getByRole('link', { name: /添加计划/ })).toHaveCount(0)
  await expect(page.locator('#new-cash-plan')).toHaveCount(0)
  await expect(page.getByRole('link', { name: '定投管理 →' })).toBeVisible()

  await page.goto('/accounts?view=calendar')
  await expect(page.getByRole('heading', { name: '资金计划' })).toHaveCount(0)

  await page.goto('/investment-plans')
  await expect(page.getByRole('heading', { level: 1, name: '定投核对' })).toBeVisible()
})

test('资金日历只列账本实际买卖，并可下钻到当日流水', async ({ page }) => {
  await page.goto('/accounts?view=calendar&month=2026-06&day=2026-06-15')
  await expect(page.getByRole('heading', { level: 1, name: '资金日历' })).toBeVisible()
  await expect(page.getByRole('navigation', { name: '资产视图' }).getByRole('link', { name: '资金日历' })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('navigation', { name: '账户中心视图' })).toHaveCount(0)
  await expect(page.getByRole('navigation', { name: '记录视图' })).toHaveCount(0)
  await expect(page.getByText('实际买入').first()).toBeVisible()
  // 计划层内容不再出现在日历上
  await expect(page.getByText('本月定投计划')).toHaveCount(0)
  await expect(page.getByText('待处理计划')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: '6 月 15 日明细' })).toBeVisible()
  await expect(page.getByText('沪深300ETF').first()).toBeVisible()
  await expect(page.getByText('易方达消费行业').first()).toBeVisible()

  await page.getByRole('link', { name: '沪深300ETF' }).click()
  await expect(page).toHaveURL(/\/transactions\?date=2026-06-15&type=BUY/)
  await expect(page.getByText('2026-06-15 当日')).toBeVisible()
  await expect(page.getByRole('cell', { name: /沪深300ETF.*510300/ })).toBeVisible()
})
