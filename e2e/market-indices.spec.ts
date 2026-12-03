import { expect, test } from '@playwright/test'

test('看盘主要指数：仅请求中美行情，桌面自动滚动，手机可暂停和手动浏览', async ({ page }) => {
  const requestedMarkets = new Set<string | null>()
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.pathname === '/api/market-indices') requestedMarkets.add(url.searchParams.get('market'))
  })
  await page.route('**/api/market-indices?market=us', (route) => route.fulfill({
    json: { quotes: [{
      symbol: '^GSPC', price: 7344.73, prevClose: 7297.49, changePct: 0.0065,
      tradingDate: '2026-11-30', asOf: '2026-12-01T02:38:10Z', source: 'YAHOO',
    }] },
  }))
  await page.setViewportSize({ width: 1280, height: 950 })
  await page.goto('/watch')

  const board = page.getByRole('region', { name: '主要指数', exact: true })
  const ticker = board.getByRole('region', { name: '中美指数行情', exact: true })
  const indices = ticker.getByRole('listitem')
  await expect(indices).toHaveCount(7)
  await expect(ticker.getByRole('list').locator('.market-index-label > strong')).toHaveText([
    '上证指数', '沪深300', '创业板指', '科创50', '标普500', '纳斯达克100', '费城半导体',
  ])
  const sp500 = indices.filter({ hasText: '标普500' })
  await expect(sp500).toContainText('7,344.73')
  await expect(sp500).toContainText('+47.24')
  await expect(sp500).toContainText('+0.65%')
  await expect(sp500.locator('time')).toHaveText('2026-11-30 21:38')
  await expect(ticker.getByRole('listitem').filter({ hasText: '暂无报价' })).toHaveCount(2)
  expect([...requestedMarkets].sort()).toEqual(['cn', 'us'])

  const offset = () => ticker.evaluate((element) => element.scrollLeft)
  await expect.poll(offset).toBeGreaterThan(12)
  await board.getByRole('button', { name: '暂停滚动' }).click()
  await expect(board.getByRole('button', { name: '继续滚动' })).toBeVisible()

  await page.setViewportSize({ width: 390, height: 844 })
  await ticker.evaluate((element) => { element.scrollLeft = 480 })
  await expect.poll(offset).toBe(480)
  await ticker.focus()
  await ticker.press('ArrowRight')
  await expect.poll(offset).toBeGreaterThan(480)
  const manualOffset = await offset()
  await board.getByRole('button', { name: '继续滚动' }).click()
  await expect.poll(offset).toBeGreaterThan(manualOffset + 12)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
  await expect(page.getByRole('heading', { name: '组合当日盈亏' })).toBeVisible()
})

test('减少动态效果时，行情带可以手动浏览', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 360, height: 800 })
  await page.goto('/watch')

  const ticker = page.getByRole('region', { name: '中美指数行情', exact: true })
  await expect(ticker.getByRole('listitem')).toHaveCount(7)
  await expect(page.getByRole('button', { name: '暂停滚动' })).toBeHidden()
  // A fractional layout offset can round to 1px before any manual scroll.
  expect(await ticker.evaluate((element) => element.scrollLeft)).toBeLessThanOrEqual(1)
  await ticker.evaluate((element) => { element.scrollLeft = element.scrollWidth })
  await expect.poll(() => ticker.evaluate((element) => element.scrollLeft)).toBeGreaterThan(800)
})

test('指数行情 API 使用固定市场列表，并要求有效会话', async ({ request, playwright }) => {
  for (const [market, expected] of [
    ['cn', ['sh000001', 'sh000300', 'sz399006', 'sh000688']],
    ['us', ['^GSPC', '^NDX', '^SOX']],
  ] as const) {
    const response = await request.get(`/api/market-indices?market=${market}`)
    expect(response.ok()).toBe(true)
    expect(response.headers()['cache-control']).toBe('private, no-store')
    const { quotes } = await response.json()
    expect(quotes.map((quote: { symbol: string }) => quote.symbol)).toEqual(expected)
    expect(quotes.every((quote: { kind: string }) => quote.kind === 'SIMULATED')).toBe(true)
  }
  expect((await request.get('/api/market-indices?market=kr')).status()).toBe(400)
  expect((await request.get('/api/market-indices?market=other')).status()).toBe(400)
  const anonymous = await playwright.request.newContext({ baseURL: 'http://localhost:3200', storageState: { cookies: [], origins: [] } })
  try {
    expect((await anonymous.get('/api/market-indices?market=cn')).status()).toBe(401)
  } finally {
    await anonymous.dispose()
  }
})
