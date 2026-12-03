import { test, expect } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import path from 'node:path'

const rawReport = '/api/desktop/daily-report-snapshot'
const routes = ['/api/desktop/glance', '/api/desktop/tasks', '/api/desktop/daily-report', rawReport]

test('桌面接口 Cookie 契约及禁止全局 Key', async ({ request, playwright }) => {
  for (const route of routes) {
    const response = await request.get(route)
    expect(response.status()).toBe(200)
    expect(response.headers()['cache-control']).toBe('private, no-store')
    const data = await response.json()
    expect(data.scope).toEqual({
      userId: expect.any(String), familyId: expect.any(String), familyName: expect.any(String),
    })
    if (route === '/api/desktop/daily-report') {
      const { report } = data
      if (report.pnl != null) {
        const leadersTotal = report.leaders.reduce((sum: number, row: { pnl: number }) => sum + row.pnl, 0)
        expect(leadersTotal + report.remainingPnl).toBeCloseTo(report.pnl, 2)
      }
      expect(JSON.stringify(report)).not.toMatch(/"(?:accountId|costBasis|netWorth|quantity)":/)
    }
  }
  const anonymous = await playwright.request.newContext({ baseURL: 'http://localhost:3200', storageState: { cookies: [], origins: [] } })
  const headerCases: Record<string, string>[] = [{}, { authorization: 'Bearer e2e-test-key' }, { authorization: 'Bearer invalid-session' }]
  try {
    for (const route of routes) {
      for (const headers of headerCases) {
        const response = await anonymous.get(route, { headers })
        expect(response.status()).toBe(401)
        expect(response.headers()['cache-control']).toBe('private, no-store')
      }
    }
  } finally { await anonymous.dispose() }
})

test('Bearer 会话独立待办、切换家庭与服务端注销', async ({ playwright }) => {
  const client = await playwright.request.newContext({ baseURL: 'http://localhost:3200', storageState: { cookies: [], origins: [] } })
  const db = new PrismaClient({ datasourceUrl: `file:${path.resolve('prisma/e2e.db')}` })
  const email = `desktop-e2e-${Date.now()}@test.local`
  const familyIds: string[] = []
  const reportSymbol = 'USDLYSNAP'
  let userId: string | undefined
  try {
    const registration = await client.post('/api/auth/register', { data: { email, password: 'desktop-e2e-password' } })
    expect(registration.status()).toBe(200)
    const { token } = await registration.json()
    // 新上下文只发送 Bearer，避免注册返回的 Cookie 掩盖 Bearer 认证问题。
    const bearer = await playwright.request.newContext({
      baseURL: 'http://localhost:3200', storageState: { cookies: [], origins: [] },
      extraHTTPHeaders: { authorization: `Bearer ${token}` },
    })
    try {
      const first = await bearer.post('/api/family', { data: { name: '桌面契约甲家' } })
      expect(first.status()).toBe(200)
      familyIds.push((await first.json()).familyId)
      // tasks 在未调用 glance 时即可独立给出 scope。
      const tasksResponse = await bearer.get(routes[1])
      expect(tasksResponse.status()).toBe(200)
      const taskData = await tasksResponse.json()
      userId = taskData.scope.userId
      expect(taskData).toEqual({
        ok: true, scope: { userId, familyId: familyIds[0], familyName: '桌面契约甲家' }, totalCount: 0, tasks: [],
      })
      const glanceResponse = await bearer.get(`${routes[0]}?familyId=untrusted`)
      expect(glanceResponse.status()).toBe(200)
      const data = await glanceResponse.json()
      expect(data).toEqual({
        ok: true, scope: taskData.scope,
        netWorth: { netWorth: 0, investable: 0, dayPnl: null, dayPct: null },
        valuation: { status: 'UNAVAILABLE', asOfDate: null, quoteAsOf: null, syncedAt: expect.any(String), coveragePct: null },
      })
      const account = await db.account.create({ data: { familyId: familyIds[0], name: '日报历史证券', type: 'BROKERAGE' } })
      const asset = await db.asset.create({ data: {
        familyId: familyIds[0], symbol: reportSymbol, name: '跨午夜美股', cls: 'STOCK', currency: 'USD',
      } })
      await db.transaction.createMany({ data: [
        { type: 'BUY', occurredAt: new Date('2020-11-25T14:45:00Z'), quantity: 10, price: 10 },
        { type: 'BUY', occurredAt: new Date('2020-11-27T16:50:00Z'), quantity: 1, price: 11 },
        { type: 'SELL', occurredAt: new Date('2020-11-30T15:00:00Z'), quantity: 11, price: 12 },
      ].map((row) => ({ ...row, type: row.type as 'BUY' | 'SELL', accountId: account.id, assetId: asset.id, familyId: familyIds[0] })) })
      await db.priceBar.createMany({ data: [
        { date: new Date('2020-11-25T00:00:00Z'), close: 10 },
        { date: new Date('2020-11-27T00:00:00Z'), close: 12 },
      ].map((row) => ({ ...row, symbol: reportSymbol, source: 'TEST-CLOSE' })) })
      const historical = await bearer.get(`${rawReport}?date=2020-11-27&familyId=untrusted`)
      expect(historical.status()).toBe(200)
      expect(await historical.json()).toMatchObject({
        ok: true, scope: taskData.scope, snapshot: {
          date: '2020-11-27',
          assets: [{
            id: asset.id, us: true,
            sessions: [
              { day: '2020-11-26', startQty: 10, endQty: 10, previousClose: 10, close: null, closed: false },
              { day: '2020-11-27', startQty: 10, endQty: 11, previousClose: 10, close: 12, closed: false },
            ],
            operations: [{ exchangeDay: '2020-11-27', beijingDay: '2020-11-28', type: 'BUY', quantity: 1 }],
          }],
        },
      })
      const goldBars = [new Date('2020-11-20T00:00:00Z'), new Date('2020-11-21T00:00:00Z')]
      const gold = await db.asset.create({ data: {
        familyId: familyIds[0], symbol: 'AU99.99', name: '可交易黄金', cls: 'GOLD', manual: true,
      } })
      const ring = await db.asset.create({ data: {
        familyId: familyIds[0], symbol: 'GOLDRING', name: '首饰', cls: 'GOLD', manual: true,
      } })
      await db.transaction.createMany({ data: [
        { assetId: gold.id, type: 'BUY' as const, occurredAt: new Date('2020-11-18T02:00:00Z'), quantity: 8, price: 390, amount: 3120 },
        { assetId: gold.id, type: 'VALUATION' as const, occurredAt: new Date('2020-11-18T03:00:00Z'), amount: 99999 },
        { assetId: ring.id, type: 'VALUATION' as const, occurredAt: new Date('2020-11-18T04:00:00Z'), amount: 5000 },
      ].map((row) => ({ ...row, accountId: account.id, familyId: familyIds[0] })) })
      await db.priceBar.createMany({ data: [
        { symbol: 'AU9999', date: goldBars[0], close: 400, source: 'TEST-CLOSE' },
        { symbol: 'AU9999', date: goldBars[1], close: 410, source: 'TEST-CLOSE' },
        { symbol: 'AU99.99', date: goldBars[1], close: 1, source: 'TEST-CLOSE' },
      ] })
      const goldDay = await bearer.get(`${rawReport}?date=2020-11-21`)
      expect(goldDay.status()).toBe(200)
      const goldSnapshot = await goldDay.json()
      expect(goldSnapshot.snapshot).toMatchObject({
        capital: [{ amount: 5000, currency: 'CNY' }],
        assets: [{
          id: gold.id,
          sessions: [{
            day: '2020-11-21', startQty: 8, endQty: 8, previousClose: 400, close: 410, closed: true, minutes: [],
          }],
        }],
      })
      expect((await bearer.get(`${rawReport}?date=2020-02-31`)).status()).toBe(400)
      const second = await bearer.post('/api/family', { data: { name: '桌面契约乙家' } })
      expect(second.status()).toBe(200)
      familyIds.push((await second.json()).familyId)
      expect((await (await bearer.get(routes[0])).json()).scope.familyId).toBe(familyIds[1])
      expect((await bearer.post('/api/family/switch', { data: { familyId: 'not-a-member' } })).status()).toBe(403)
      expect((await bearer.post('/api/family/switch', { data: { familyId: familyIds[0] } })).status()).toBe(200)
      for (const route of routes) expect((await (await bearer.get(route)).json()).scope).toEqual(taskData.scope)
      expect((await bearer.post('/api/auth/logout')).status()).toBe(200)
      for (const route of routes) expect((await bearer.get(route)).status()).toBe(401)
    } finally { await bearer.dispose() }
  } finally {
    const user = userId ? { id: userId } : await db.user.findUnique({ where: { email } })
    if (user) await db.session.deleteMany({ where: { userId: user.id } })
    await db.familySpace.deleteMany({ where: { id: { in: familyIds } } })
    await db.priceBar.deleteMany({ where: { symbol: reportSymbol } })
    await db.priceBar.deleteMany({ where: { symbol: { in: ['AU9999', 'AU99.99'] }, date: { in: [new Date('2020-11-20T00:00:00Z'), new Date('2020-11-21T00:00:00Z')] } } })
    if (user) await db.user.delete({ where: { id: user.id } })
    await db.$disconnect()
    await client.dispose()
  }
})
