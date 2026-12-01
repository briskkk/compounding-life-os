import { expect, test } from '@playwright/test'

test('等待服务端期间反馈切页进度，完成后保留正确的激活入口', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: '收起侧栏' }).click()
  const navigation = page.getByRole('navigation', { name: '主导航' })
  const overview = navigation.getByRole('link', { name: '总览' })
  const assets = navigation.getByRole('link', { name: '资产' })
  const responseGate = Promise.withResolvers<void>()

  await page.route((url) => url.pathname === '/positions' && url.searchParams.has('_rsc'), async (route) => {
    await responseGate.promise
    await route.continue()
  })

  try {
    await assets.focus()
    await assets.press('Enter')
    await expect(assets.getByRole('status')).toHaveText('正在加载页面')
    await expect(assets.getByRole('status').locator('[aria-hidden="true"]')).toBeVisible()
    await expect(overview).toHaveAttribute('aria-current', 'page')
  } finally {
    responseGate.resolve()
  }

  await expect(page.getByRole('heading', { name: '资产', exact: true })).toBeVisible()
  await expect(assets).toHaveAttribute('aria-current', 'page')
  await expect(assets.getByRole('status')).toBeEmpty()
})
