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

  test('未登录访问 /api/thermometer/qdii 返回 401，登录后返回双口径溢价与历史曲线载荷', async ({ request, playwright }) => {
    const anon = await playwright.request.newContext({
      baseURL: 'http://127.0.0.1:3200',
      storageState: { cookies: [], origins: [] },
    })
    try {
      expect((await anon.get('/api/thermometer/qdii')).status()).toBe(401)
      expect((await anon.get('/api/thermometer/qdii/history?symbol=513100')).status()).toBe(401)
    } finally {
      await anon.dispose()
    }

    const liveRes = await request.get('/api/thermometer/qdii')
    expect(liveRes.status()).toBe(200)
    expect(liveRes.headers()['cache-control']).toContain('no-store')
    const liveJson = await liveRes.json()
    expect(liveJson.ok).toBe(true)
    expect(liveJson.data.futures?.nq).toBeTruthy()
    expect(liveJson.data.futures?.es).toBeTruthy()
    expect(Array.isArray(liveJson.data.etfs)).toBe(true)
    expect(liveJson.data.etfs.length).toBeGreaterThanOrEqual(13)

    const histRes = await request.get('/api/thermometer/qdii/history?symbol=513100')
    expect(histRes.status()).toBe(200)
    const histJson = await histRes.json()
    expect(histJson.ok).toBe(true)
    expect(histJson.data.symbol).toBe('513100')
    expect(histJson.data.points.length).toBeGreaterThan(100)
    expect(histJson.data.stats.medianRate).not.toBeNull()
  })

  test('海外宽基 QDII 溢价二级子页：从市场温度进入并完成筛选、历史走势与建仓试算', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (err) => errors.push(err.message))

    await page.goto('/thermometer')
    const subNav = page.getByRole('navigation', { name: '市场温度视图' })
    await expect(subNav.getByRole('link', { name: 'QDII 溢价', exact: true })).toBeVisible()
    await subNav.getByRole('link', { name: 'QDII 溢价', exact: true }).click()

    await expect(page).toHaveURL(/\/thermometer\/qdii/)
    await expect(page.getByRole('heading', { name: '海外宽基 QDII 溢价监控', level: 1 })).toBeVisible()
    await expect(page.getByRole('heading', { name: '纳斯达克 100 最低溢价' })).toBeVisible()
    await expect(page.getByRole('heading', { name: '标普 500 最低溢价' })).toBeVisible()
    await expect(page.getByRole('heading', { name: '海外宽基仓位缺口' })).toBeVisible()
    await expect(page.getByRole('heading', { name: '海外宽基 ETF 实时溢价对比' })).toBeVisible()
    await expect(page.getByRole('heading', { name: '场内溢价 vs 场外限额建仓试算' })).toBeVisible()
    await expect(page.getByRole('heading', { name: '溢价纪律与目标配置' })).toBeVisible()

    // 切换指数分组筛选
    const filterGroup = page.getByRole('group', { name: '溢价列表筛选' })
    await filterGroup.getByRole('button', { name: /^标普 500/ }).click()
    await expect(page.getByText('513500')).toBeVisible()
    await expect(page.getByText('513100')).toHaveCount(0)
    await filterGroup.getByRole('button', { name: /^全部/ }).click()
    await expect(page.getByText('513100')).toBeVisible()

    // 等待历史溢价曲线统计就绪
    await expect(page.getByText(/有效交易日样本/)).toBeVisible()
    await expect(page.getByText(/\d+ 天/)).toBeVisible()

    expect(errors).toEqual([])
  })
})
