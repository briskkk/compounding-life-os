import { expect, test } from '@playwright/test'

test('旧日报入口回到看盘，看盘和搜索已移除网页版日报', async ({ page }) => {
  await page.goto('/watch/daily')
  await expect(page).toHaveURL(/\/watch$/)
  await expect(page.getByRole('heading', { name: '看盘', level: 1 })).toBeVisible()
  await expect(page.getByRole('region', { name: '分组当日表现' })).toBeVisible()

  await page.goto('/watch?report=1')
  await expect(page.getByRole('heading', { name: '组合当日盈亏' })).toBeVisible()
  await expect(page.getByRole('button', { name: '投资日报', exact: true })).toHaveCount(0)
  await expect(page.getByRole('dialog', { name: '投资日报' })).toHaveCount(0)

  await page.keyboard.press('Control+k')
  await page.getByLabel('搜索页面').fill('投资日报')
  await expect(page.getByRole('option', { name: /投资日报/ })).toHaveCount(0)
})
