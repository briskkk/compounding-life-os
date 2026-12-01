import { test, expect } from '@playwright/test'

// App 专用 API（/api/monthly-summary、/api/monthly-trend、/api/assets、/api/performance）。
// 服务器由 playwright.config.ts 的 webServer.env 注入测试密钥 PORTFOLIO_API_KEY=e2e-test-key。
// 种子数据无 SavingsEntry 记录：储蓄相关字段断言的是文档约定的空态行为。
const API_KEY = 'e2e-test-key'
const AUTH = { headers: { authorization: `Bearer ${API_KEY}` } }

const APP_ROUTES = [
  '/api/monthly-summary',
  '/api/monthly-trend',
  '/api/assets',
  '/api/performance',
  '/api/goals',
  '/api/mobile/summary',
  '/api/mobile/returns-calendar?month=2026-06',
]

function currentMonth(timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date()).slice(0, 7)
}

test.describe('App API 认证（Bearer Token）', () => {
  for (const route of APP_ROUTES) {
    test(`${route}：无凭证返回 401`, async ({ browser }) => {
      // 独立无 cookie 的 context：storageState 登录态不得干扰"无凭证"断言
      const context = await browser.newContext({ baseURL: 'http://localhost:3200', storageState: { cookies: [], origins: [] } })
      const res = await context.request.get(route)
      expect(res.status()).toBe(401)
      const json = await res.json()
      expect(json.error).toBe('Unauthorized')
      await context.close()
    })

    test(`${route}：错误 token 返回 401`, async ({ browser }) => {
      const context = await browser.newContext({ baseURL: 'http://localhost:3200', storageState: { cookies: [], origins: [] } })
      const res = await context.request.get(route, { headers: { authorization: 'Bearer wrong-key' } })
      expect(res.status()).toBe(401)
      await context.close()
    })

    test(`${route}：正确 token 返回 200`, async ({ request }) => {
      const res = await request.get(route, AUTH)
      expect(res.ok()).toBeTruthy()
    })
  }

  test('全局只读 Key 不能新增流水或冲正', async ({ browser }) => {
    const context = await browser.newContext({ baseURL: 'http://localhost:3200', storageState: { cookies: [], origins: [] } })
    const create = await context.request.post('/api/transactions', AUTH)
    expect(create.status()).toBe(401)
    expect((await create.json()).error).toBe('User session required')
    const reverse = await context.request.post('/api/transactions/nonexistent/reverse', AUTH)
    expect(reverse.status()).toBe(401)
    expect((await reverse.json()).error).toBe('User session required')
    for (const route of [
      '/api/fund-operations/confirm-nav',
      '/api/fund-operations/confirm-settlement',
      '/api/reviews/current',
      '/api/reconciliation',
    ]) {
      const response = route === '/api/reviews/current'
        ? await context.request.put(route, AUTH)
        : await context.request.post(route, AUTH)
      expect(response.status()).toBe(401)
      expect((await response.json()).error).toBe('User session required')
    }
    await context.close()
  })
})

test.describe('A：FIRE 投影与在途资产契约', () => {
  test('goals 与 mobile summary 下发同源投影及完整在途结构', async ({ request }) => {
    const [goalsResponse, summaryResponse] = await Promise.all([
      request.get('/api/goals'),
      request.get('/api/mobile/summary'),
    ])
    expect(goalsResponse.ok()).toBeTruthy()
    expect(summaryResponse.ok()).toBeTruthy()
    const goals = await goalsResponse.json()
    const summary = await summaryResponse.json()
    expect(goals.goals.length).toBeGreaterThan(0)
    for (const goal of goals.goals) {
      expect(goal.projection.points.length).toBeLessThanOrEqual(120)
      expect(goal.projection.points[0]).toEqual(expect.objectContaining({
        month: expect.any(Number),
        p10: expect.any(Number),
        p50: expect.any(Number),
        p90: expect.any(Number),
      }))
    }
    expect(summary.fire.map((goal: { id: string }) => goal.id)).toEqual(goals.goals.map((goal: { id: string }) => goal.id))
    expect(summary.inTransit).toEqual(expect.objectContaining({
      total: expect.any(Number),
      purchase: expect.any(Number),
      redemption: expect.any(Number),
    }))
    expect(Array.isArray(summary.pendingPurchases)).toBeTruthy()
    expect(Array.isArray(summary.pendingSettlements)).toBeTruthy()
  })
})

test.describe('/api/monthly-summary', () => {
  test('指定月份：返回文档声明的聚合字段与口径', async ({ request }) => {
    const res = await request.get('/api/monthly-summary?month=2026-06', AUTH)
    expect(res.ok()).toBeTruthy()
    const json = await res.json()

    expect(json.month).toBe('2026-06')
    expect(json.currency).toBe('CNY')

    // 空态：种子无 SavingsEntry，月度收入/支出/储蓄额为 0
    expect(json.totalIncome).toBe(0)
    expect(json.totalExpense).toBe(0)
    expect(json.savedAmount).toBe(0)

    // 2026-06 被动收入：茅台分红 2760 + ETF 分红 420 + 活期利息 412
    expect(json.passiveIncome).toBe(3592)

    // 当月房贷月供 9800（2026-06-01 REPAY）
    expect(json.fixedExpenses).toHaveLength(1)
    expect(json.fixedExpenses[0]).toMatchObject({
      name: '滨江房贷',
      amount: 9800,
      category: '住房',
      isRecurring: true,
    })
    expect(json.fixedExpenseTotal).toBe(9800)

    // 月内存在快照：liquidAssets 取月内最新快照的 investable
    expect(json.liquidAssets).toBeGreaterThan(0)
    expect(typeof json.snapshotDate).toBe('string')

    expect(Array.isArray(json.liabilities)).toBeTruthy()
    expect(json.liabilities[0]).toMatchObject({
      name: '滨江房贷',
      type: 'MORTGAGE',
      monthlyPayment: 9800,
    })
    // 北京时间 6 月末只计 17 期月供，排除 7 月 1 日的还款，即使服务器运行在 UTC。
    expect(json.liabilities[0].remainingAmount).toBe(2033400)
  })

  test('越界 month 参数（2026-13）：回落到当前月份', async ({ request }) => {
    const res = await request.get('/api/monthly-summary?month=2026-13', AUTH)
    expect(res.ok()).toBeTruthy()
    const json = await res.json()
    expect(json.month).toBe(currentMonth('Asia/Shanghai'))
  })

  test('缺少 month 参数：回落到当前月份', async ({ request }) => {
    const res = await request.get('/api/monthly-summary', AUTH)
    expect(res.ok()).toBeTruthy()
    const json = await res.json()
    expect(json.month).toBe(currentMonth('Asia/Shanghai'))
  })

  test('非法 month 参数：回落到当前月份', async ({ request }) => {
    const res = await request.get('/api/monthly-summary?month=abc', AUTH)
    expect(res.ok()).toBeTruthy()
    const json = await res.json()
    expect(json.month).toBe(currentMonth('Asia/Shanghai'))
  })

  test('快照之前的月份：liquidAssets 为 0，snapshotDate 为 null', async ({ request }) => {
    // 首个快照产生于 2025-01（首笔流水日），2024-12 之前无任何快照
    const res = await request.get('/api/monthly-summary?month=2024-12', AUTH)
    expect(res.ok()).toBeTruthy()
    const json = await res.json()
    expect(json.month).toBe('2024-12')
    expect(json.liquidAssets).toBe(0)
    expect(json.snapshotDate).toBeNull()
  })
})

test.describe('/api/monthly-trend', () => {
  test('默认返回 12 个月，按时间升序，字段齐备', async ({ request }) => {
    const res = await request.get('/api/monthly-trend', AUTH)
    expect(res.ok()).toBeTruthy()
    const json = await res.json()

    expect(json.currency).toBe('CNY')
    expect(json.months).toHaveLength(12)

    const names = json.months.map((m: { month: string }) => m.month)
    expect(names).toEqual([...names].sort())
    expect(names.at(-1)).toBe(currentMonth('UTC'))

    for (const m of json.months) {
      expect(typeof m.totalIncome).toBe('number')
      expect(typeof m.totalExpense).toBe('number')
      expect(typeof m.savedAmount).toBe('number')
      // 空态：种子无储蓄记录，savingsRate 为 null（与 Web UI 口径一致）
      expect(m.savingsRate).toBeNull()
      expect(typeof m.netWorth).toBe('number')
      expect(typeof m.investable).toBe('number')
      expect(typeof m.liabilitiesTotal).toBe('number')
    }
  })

  test('months=3：返回最近 3 个月', async ({ request }) => {
    const res = await request.get('/api/monthly-trend?months=3', AUTH)
    expect(res.ok()).toBeTruthy()
    const json = await res.json()
    expect(json.months).toHaveLength(3)
    expect(json.months.at(-1).month).toBe(currentMonth('UTC'))
  })

  for (const value of ['0', '25', 'abc']) {
    test(`months=${value} 越界/非法：回退默认 12`, async ({ request }) => {
      const res = await request.get(`/api/monthly-trend?months=${value}`, AUTH)
      expect(res.ok()).toBeTruthy()
      const json = await res.json()
      expect(json.months).toHaveLength(12)
    })
  }

  test('months=24：按种子快照起始月份核对余额', async ({ request }) => {
    const res = await request.get('/api/monthly-trend?months=24', AUTH)
    expect(res.ok()).toBeTruthy()
    const json = await res.json()
    expect(json.months).toHaveLength(24)
    for (const month of json.months) {
      if (month.month < '2025-01') {
        expect(month.netWorth).toBe(0)
        expect(month.investable).toBe(0)
      } else {
        expect(month.netWorth).toBeGreaterThan(0)
        expect(month.investable).toBeGreaterThan(0)
      }
    }
    expect(json.months.at(-1).netWorth).toBeGreaterThan(0)
  })

  test('负债列表：foldLiability 折叠流水后的真实余额', async ({ request }) => {
    const res = await request.get('/api/monthly-trend?months=1', AUTH)
    expect(res.ok()).toBeTruthy()
    const json = await res.json()

    expect(json.liabilities).toHaveLength(1)
    const mortgage = json.liabilities[0]
    expect(mortgage.name).toBe('滨江房贷')
    expect(mortgage.type).toBe('MORTGAGE')
    // 放款 2,200,000 − 18 期月供 9,800（2025-02 … 2026-07）
    expect(mortgage.balance).toBe(2_023_600)
    // monthlyPayment 仅统计当前月还款，无还款为 null
    expect(mortgage.monthlyPayment === null || typeof mortgage.monthlyPayment === 'number').toBeTruthy()
  })
})

test.describe('/api/performance', () => {
  test('返回收益归因与风险指标字段', async ({ request }) => {
    const res = await request.get('/api/performance', AUTH)
    expect(res.ok()).toBeTruthy()
    const json = await res.json()

    // 净投入与投资收益四舍五入到整数
    expect(json.dateBasis).toBe('market')
    expect(json.asOfDate).toBe(json.curve.at(-1)?.date)
    expect(Number.isInteger(json.contributions)).toBeTruthy()
    expect(Number.isInteger(json.investmentReturn)).toBeTruthy()
    // 种子数据有完整日线，TWR 与风险指标可计算。
    expect(typeof json.twrCumulative).toBe('number')
    expect(json.twrStatus).toBe('AVAILABLE')
    expect(json.twrBasisDate < json.twrAsOfDate).toBe(true)
    const elapsedDays = (Date.parse(json.twrAsOfDate) - Date.parse(json.twrBasisDate)) / 86400000
    expect(json.twrAnnualized).toBeCloseTo((1 + json.twrCumulative) ** (365 / elapsedDays) - 1)
    expect(Number.isFinite(Date.parse(json.xirrAsOf))).toBe(true)
    expect(typeof json.twrAnnualized).toBe('number')
    // 房产现金腿跨出可投资范围。原现金流不再产生求解区间内的 XIRR。
    expect(json.xirr).toBeNull()
    expect(json.xirrStatus).toBe('UNAVAILABLE')
    expect(typeof json.maxDrawdown).toBe('number')
    expect(typeof json.annualizedVolatility).toBe('number')
    expect(json.benchmarkSymbol).toBe('sh000300')
    expect(json.curve.length).toBeGreaterThan(0)
    expect(json.curve[0]).toEqual(expect.objectContaining({
      date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      pct: expect.any(Number),
      mwrPct: expect.any(Number),
    }))
    expect('benchmarkPct' in json.curve[0]).toBeTruthy()
  })
})

test.describe('/api/assets', () => {
  test('资产构成 7 类全量、pct 合计 ≈ 1，曲线与数值字段齐备', async ({ request }) => {
    const res = await request.get('/api/assets', AUTH)
    expect(res.ok()).toBeTruthy()
    const json = await res.json()

    expect(json.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(typeof json.netWorth).toBe('number')
    expect(typeof json.investable).toBe('number')
    expect(json.netWorth).toBeGreaterThan(0)
    expect(json.investable).toBeGreaterThan(0)
    expect(typeof json.cashRatio).toBe('number')

    // 种子有投资组合持仓，最大单一持仓应可识别
    expect(json.concentration).not.toBeNull()
    expect(typeof json.concentration.name).toBe('string')
    expect(json.concentration.pct).toBeGreaterThan(0)

    // 7 类全量，按 ALL_CLASSES 顺序输出
    expect(json.composition.map((c: { class: string }) => c.class)).toEqual([
      'STOCK',
      'FUND',
      'ETF',
      'CASH',
      'GOLD',
      'HUAWEI_STOCK',
      'REAL_ESTATE',
    ])
    const pctSum = json.composition.reduce((s: number, c: { pct: number }) => s + c.pct, 0)
    expect(Math.abs(pctSum - 1)).toBeLessThan(0.01)
    // composition 为总资产口径（含房产/华为股票），净资产 = 总资产 − 负债，应严格更小
    const valueSum = json.composition.reduce((s: number, c: { value: number }) => s + c.value, 0)
    expect(valueSum).toBeGreaterThan(json.netWorth)

    expect(Array.isArray(json.dimensions.style)).toBeTruthy()
    expect(Array.isArray(json.dimensions.market)).toBeTruthy()
    expect(json.dimensions.style.length).toBeGreaterThan(0)
    expect(json.dimensions.market.length).toBeGreaterThan(0)
    expect(json.dimensions.style.reduce((sum: number, row: { pct: number }) => sum + row.pct, 0)).toBeCloseTo(1)
    expect(json.dimensions.market.reduce((sum: number, row: { pct: number }) => sum + row.pct, 0)).toBeCloseTo(1)

    // 净资产曲线：最近 90 个快照日，升序
    expect(json.series.length).toBeGreaterThan(0)
    expect(json.series.length).toBeLessThanOrEqual(90)
    const dates = json.series.map((p: { date: string }) => p.date)
    expect(dates).toEqual([...dates].sort())
    for (const p of json.series) {
      expect(p.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      expect(typeof p.netWorth).toBe('number')
      expect(typeof p.investable).toBe('number')
    }
  })
})

test.describe('B：移动端服务端收尾契约', () => {
  test('收益日历只返回真实观察日，并附估值证据、流水和月年汇总', async ({ request }) => {
    const response = await request.get('/api/mobile/returns-calendar?month=2026-06')
    expect(response.ok()).toBeTruthy()
    const json = await response.json()
    expect(json.month).toBe('2026-06')
    expect(json.dateBasis).toBe('market')
    expect(json.days.length).toBeGreaterThan(0)
    for (const day of json.days) {
      expect(day.date.startsWith('2026-06-')).toBeTruthy()
      expect(typeof day.pnl).toBe('number')
      expect(day.pnlPct === null || typeof day.pnlPct === 'number').toBeTruthy()
      expect(['CLOSED', 'NO_UPDATE', 'FLOW_ONLY']).not.toContain(day.valuationStatus)
      expect(Array.isArray(day.gaps)).toBeTruthy()
      expect(Array.isArray(day.transactions)).toBeTruthy()
    }
    expect(json.yearSummary.months).toHaveLength(12)
    expect(json.monthSummary.observationDays).toBe(json.days.length)
    expect(json.monthSummary.pnl).toBeCloseTo(json.days.reduce((sum: number, day: { pnl: number }) => sum + day.pnl, 0), 2)
  })

  test('持仓下发 style、marketGroup、strategyGroup 与 tags', async ({ request }) => {
    const response = await request.get('/api/positions')
    expect(response.ok()).toBeTruthy()
    const json = await response.json()
    expect(json.positions.length).toBeGreaterThan(0)
    for (const position of json.positions) {
      expect(['DOMESTIC', 'OFFSHORE']).toContain(position.marketGroup)
      expect(Array.isArray(position.tags)).toBeTruthy()
      expect(position.style === null || typeof position.style === 'string').toBeTruthy()
      expect(typeof position.strategyGroup).toBe('string')
    }
  })

  test('复盘笔记可通过 REST 保存并由同一读取端点看到', async ({ request }) => {
    const current = await request.get('/api/reviews/current?period=THIS_MONTH')
    const evidence = await current.json()
    const note = `App REST E2E ${Date.now()}`
    const saved = await request.put('/api/reviews/current', {
      data: { period: 'THIS_MONTH', startDate: evidence.range.startDate, note, status: 'DRAFT' },
    })
    expect(saved.ok()).toBeTruthy()
    const reread = await request.get('/api/reviews/current?period=THIS_MONTH')
    expect((await reread.json()).savedReview.note).toBe(note)
  })

  test('账户对账 REST 追加证据；基金确认 REST 对无效流水诚实拒绝', async ({ request }) => {
    const summary = await (await request.get('/api/mobile/summary')).json()
    const reconciled = await request.post('/api/reconciliation', {
      data: {
        accountId: summary.accounts[0].id,
        observedValueCny: summary.accounts[0].marketValue,
        source: 'E2E 外部账单',
      },
    })
    expect(reconciled.ok()).toBeTruthy()
    expect(typeof (await reconciled.json()).differenceCny).toBe('number')

    for (const route of ['/api/fund-operations/confirm-nav', '/api/fund-operations/confirm-settlement']) {
      const response = await request.post(route, { data: { transactionId: 'not-found' } })
      expect(response.status()).toBe(400)
      expect(typeof (await response.json()).error).toBe('string')
    }
  })
})

test.describe('APP 幂等写入与游标分页', () => {
  test('同一 Idempotency-Key 重试不重复记账，换请求体返回 409', async ({ request }) => {
    const [summaryRes, positionsRes] = await Promise.all([
      request.get('/api/mobile/summary'),
      request.get('/api/positions'),
    ])
    const summary = await summaryRes.json()
    const positions = await positionsRes.json()
    const body = {
      accountId: summary.accounts[0].id,
      assetId: positions.positions[0].assetId,
      type: 'DIVIDEND',
      quantity: null,
      price: null,
      amount: 1.23,
      fee: 0,
      occurredAt: new Date().toISOString(),
      note: 'E2E 幂等测试',
      settleCash: false,
    }
    const headers = { 'Idempotency-Key': 'e2e-idempotency-transaction-001' }
    const first = await request.post('/api/transactions', { data: body, headers })
    expect(first.ok()).toBeTruthy()
    const firstJson = await first.json()
    expect(firstJson.replayed).toBe(false)

    const replay = await request.post('/api/transactions', { data: body, headers })
    expect(replay.ok()).toBeTruthy()
    const replayJson = await replay.json()
    expect(replayJson).toMatchObject({ id: firstJson.id, replayed: true })

    const conflict = await request.post('/api/transactions', { data: { ...body, amount: 9.87 }, headers })
    expect(conflict.status()).toBe(409)
  })

  test('流水列表返回不重复的下一页', async ({ request }) => {
    const first = await request.get('/api/transactions?limit=2')
    const firstJson = await first.json()
    expect(firstJson.transactions).toHaveLength(2)
    expect(firstJson.page.hasMore).toBe(true)
    expect(typeof firstJson.page.nextCursor).toBe('string')

    const second = await request.get(`/api/transactions?limit=2&cursor=${firstJson.page.nextCursor}`)
    const secondJson = await second.json()
    const firstIds = new Set(firstJson.transactions.map((tx: { id: string }) => tx.id))
    expect(secondJson.transactions.every((tx: { id: string }) => !firstIds.has(tx.id))).toBe(true)
  })

  test('复盘 API 返回当期证据包与可分页的保存列表', async ({ request }) => {
    const current = await request.get('/api/reviews/current?period=THIS_MONTH&benchmark=sh000300')
    expect(current.ok()).toBeTruthy()
    const currentJson = await current.json()
    expect(currentJson.period).toBe('THIS_MONTH')
    expect(currentJson.result).toBeTruthy()

    const historical = await request.get('/api/reviews/current?period=THIS_MONTH&month=2026-08&benchmark=sh000300')
    expect(historical.ok()).toBeTruthy()
    const historicalJson = await historical.json()
    expect(historicalJson.range).toMatchObject({
      label: '2026年8月',
      startDate: '2026-08-01',
      endDate: '2026-08-31',
    })
    expect(historicalJson.result.performance.curve.every((point: { date: string }) => point.date <= '2026-08-31')).toBe(true)

    const saved = await request.get('/api/reviews?limit=5')
    expect(saved.ok()).toBeTruthy()
    const savedJson = await saved.json()
    expect(Array.isArray(savedJson.reviews)).toBe(true)
    expect(savedJson.page.limit).toBe(5)
  })
})
