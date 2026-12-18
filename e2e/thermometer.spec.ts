import { expect, test } from '@playwright/test'

test.describe('市场温度计工作台与 API', () => {
  test('未登录访问 /api/thermometer 返回 401，登录后返回完整情绪与宏观载荷', async ({ request, playwright }) => {
    const anon = await playwright.request.newContext({
      baseURL: 'http://127.0.0.1:3200',
      storageState: { cookies: [], origins: [] },
    })
    try {
      const unauth = await anon.get('/api/thermometer')
      expect(unauth.status()).toBe(401)
    } finally {
      await anon.dispose()
    }

    const res = await request.get('/api/thermometer')
    expect(res.status()).toBe(200)
    expect(res.headers()['cache-control']).toContain('no-store')
    const json = await res.json()
    expect(json.ok).toBe(true)
    expect(json.data).toBeTruthy()
    expect(json.data.gauges?.vxn).toBeTruthy()
    expect(json.data.gauges?.vix).toBeTruthy()
    expect(json.data.gauges?.gvz).toBeTruthy()
    expect(json.data.gauges?.tnx).toBeTruthy()
    expect(json.data.gauges?.dxy).toBeTruthy()
    expect(json.data.cnn).toBeTruthy()
    expect(json.data.valuations && typeof json.data.valuations === 'object').toBe(true)
  })

  test('展示全球情绪仪表盘、持仓矩阵、宽基筛选与现金弹药试算交互', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (err) => errors.push(err.message))

    await page.goto('/thermometer')
    await expect(page.getByRole('heading', { name: '市场温度计', level: 1 })).toBeVisible()

    // 四大核心仪表盘卡片
    const gauges = page.getByRole('region', { name: '全球市场恐慌与情绪仪表盘' })
    await expect(gauges.getByRole('heading', { name: '纳斯达克恐慌指数 (VXN)' })).toBeVisible()
    await expect(gauges.getByRole('heading', { name: '美股恐贪指数 (CNN + VIX)' })).toBeVisible()
    await expect(gauges.getByRole('heading', { name: 'A 股宽基综合温度' })).toBeVisible()
    await expect(gauges.getByRole('heading', { name: '黄金与宏观水位' })).toBeVisible()

    // 持仓对照矩阵与宽基估值红绿灯
    await expect(page.getByRole('heading', { name: '市场温度 × 我的持仓对照矩阵' })).toBeVisible()
    await expect(page.getByRole('heading', { name: '主流宽基估值与温度红绿灯' })).toBeVisible()

    // 宽基筛选交互
    const filterGroup = page.getByRole('group', { name: '宽基筛选' })
    const heldBtn = filterGroup.getByRole('button', { name: /^我已持有/ })
    const allBtn = filterGroup.getByRole('button', { name: /^全部/ })
    await heldBtn.click()
    await expect(heldBtn).toHaveAttribute('aria-pressed', 'true')
    await allBtn.click()
    await expect(allBtn).toHaveAttribute('aria-pressed', 'true')

    // 现金弹药分配试算器与自定义纪律规则
    await expect(page.getByRole('heading', { name: '现金弹药分配试算器' })).toBeVisible()
    await expect(page.getByRole('heading', { name: '自定义温度纪律规则' })).toBeVisible()
    await expect(page.getByRole('heading', { name: '近 1 年恐慌情绪走势 × 我的买卖打点' })).toBeVisible()
    await expect(page.getByRole('heading', { name: '持仓单标的冷热明细' })).toBeVisible()

    expect(errors).toEqual([])
  })
})
