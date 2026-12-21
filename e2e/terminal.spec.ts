import { test, expect, type Page } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import path from 'node:path'

/** 复用已有页面的开合状态。 */
async function expandHistorySection(page: Page, title: '收益率曲线' | '收益日历') {
  const details = page.locator('details', { has: page.locator('summary', { hasText: title }) })
  if (!(await details.evaluate((element) => (element as HTMLDetailsElement).open))) {
    await details.locator('summary').first().click()
  }
  await expect(details).toHaveJSProperty('open', true)
}

test('全局导航：七项任务、定投搜索与侧栏收起', async ({ page }) => {
  await page.goto('/')

  const navigation = page.getByRole('navigation', { name: '主导航' })
  await expect(navigation.getByRole('link')).toHaveCount(7)
  await expect(navigation.getByRole('link', { name: '市场温度', exact: true })).toHaveAttribute('href', '/thermometer')
  await expect(navigation.getByRole('link', { name: '记录', exact: true })).toBeVisible()

  await page.keyboard.press('Control+K')
  const command = page.getByRole('dialog', { name: '页面搜索' })
  await expect(command).toBeVisible()
  await expect(page.getByLabel('搜索页面')).toBeFocused()
  await page.getByLabel('搜索页面').fill('定投')
  await command.getByRole('option', { name: /^定投核对/ }).click()

  await expect(page).toHaveURL(/\/investment-plans/)
  await expect(navigation.getByRole('link', { name: '记录', exact: true })).toHaveAttribute('aria-current', 'page')

  await page.getByRole('button', { name: '收起侧栏' }).click()
  await expect(page.getByRole('button', { name: '展开侧栏' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('页面搜索可发现二级任务，键盘焦点停留在弹窗并归还', async ({ page }) => {
  await page.goto('/')
  const trigger = page.getByRole('button', { name: '打开页面搜索' })
  await trigger.click()
  const command = page.getByRole('dialog', { name: '页面搜索' })
  const input = page.getByLabel('搜索页面')
  await input.fill('核对账户')
  const reconciliation = command.getByRole('option', { name: '账户对账' })
  await expect(reconciliation).toBeVisible()
  await page.keyboard.press('Shift+Tab')
  await expect(reconciliation).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(input).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(command).toBeHidden()
  await expect(trigger).toBeFocused()

  await page.keyboard.press('Control+K')
  await input.fill('资金日历')
  await command.getByRole('option', { name: '资金日历' }).click()
  await expect(page).toHaveURL(/\/accounts\?view=calendar/)
})

test('总览：只展示家庭资产，旧投资视图链接仍可打开总览', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: '总览' })).toBeVisible()
  await expect(page.getByRole('heading', { name: '净资产走势' })).toBeVisible()
  const composition = page.getByRole('region', { name: '家庭资产构成' })
  const lowLiquidity = composition.locator('summary').filter({ hasText: '低流动性资产' })
  await lowLiquidity.click()
  await expect(composition.getByText('自住房产 · 滨江')).toBeVisible()
  const presentation = composition.getByRole('group', { name: '资产构成图显示方式' })
  await presentation.getByRole('button', { name: '占比', exact: true }).click()
  await expect(presentation.getByRole('button', { name: '占比', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(composition.getByRole('link', { name: '账户与负债 →' })).toHaveAttribute('href', '/accounts')
  await expect(page.getByRole('heading', { name: '待核对' })).toBeVisible()
  await expect(page.getByRole('heading', { name: '主目标进度' })).toBeVisible()
  await expect(page.getByRole('region', { name: '行情数据状态' })).toHaveCount(0)
  const scopes = page.getByRole('region', { name: '家庭资产摘要' })
  await expect(scopes.getByTestId('overview-net-worth')).toBeVisible()
  await expect(scopes.getByTestId('overview-total-assets')).toBeVisible()
  await expect(scopes.getByTestId('overview-liabilities')).toBeVisible()
  await expect(page.getByTestId('overview-today-pnl')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: '投资表现' })).toHaveCount(0)
  const tasks = page.getByRole('complementary').filter({ has: page.getByRole('heading', { name: '待核对' }) })
  await expect(tasks.getByText('待核对不等于未执行')).toBeVisible()

  await expect(page.getByRole('link', { name: '投资表现', exact: true })).toHaveCount(0)
  for (const path of ['/?view=investment', '/?period=week']) {
    await page.goto(path)
    await expect(scopes.getByTestId('overview-net-worth')).toBeVisible()
    await expect(page.getByRole('group', { name: '组合热力图' })).toHaveCount(0)
  }
  await page.setViewportSize({ width: 1280, height: 800 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('持仓页：组合配置与明细表', async ({ page }) => {
  await page.goto('/positions')
  await expect(page.getByRole('heading', { name: '持仓明细' })).toBeVisible()
  await expect(page.getByRole('button', { name: /^手动估值/ })).toBeVisible()
  await expect(page.locator('tbody tr').first()).toBeVisible()
  await expect(page.getByText('华为股票')).toHaveCount(0)
  await page.getByRole('navigation', { name: '资产视图' }).getByRole('link', { name: /结构分析/ }).click()
  await expect(page).toHaveURL(/view=composition/)
  const allocation = page.getByRole('table', { name: '组合配置概览' })
  await expect(allocation.getByRole('columnheader', { name: '目标权重' })).toBeVisible()
  await expect(page.getByRole('region', { name: '组合热力图' })).toHaveCount(0)
  await expect(page.getByRole('group', { name: '构成维度' })).toHaveCount(0)
  await allocation.getByRole('link', { name: '看未分组今日表现' }).click()
  await expect(page).toHaveURL(/\/watch\?group=.*#watch-groups/)
  const heatmap = page.getByRole('region', { name: '组合热力图' })
  const table = page.getByRole('table', { name: '组合明细' })
  await expect(heatmap).toBeVisible()
  const tile = heatmap.getByRole('button', { name: /^未分组，/ })
  const group = table.getByRole('button', { name: '未分组' })
  await expect(tile).toHaveAttribute('aria-expanded', 'true')
  await expect(group).toHaveAttribute('aria-expanded', 'true')
  const detail = page.getByRole('region', { name: '未分组 · 当日表现' })
  await expect(detail.getByRole('link', { name: '贵州茅台' })).toBeVisible()
  await expect(detail.getByRole('link', { name: '收益日历' })).toHaveAttribute('href', /scope=strategy/)
  await group.click()
  await expect(detail).toBeHidden()
  await expect(tile).toHaveAttribute('aria-expanded', 'false')
  await tile.focus()
  await page.keyboard.press('Enter')
  await expect(detail).toBeVisible()
  await page.getByLabel('搜索标的名称或代码').fill('ETF')
  await expect(page).toHaveURL(/group=.*q=ETF/)
  await expect(detail).toBeVisible()
  await table.getByRole('button', { name: '按当日盈亏排序' }).click()
  await expect(table.getByRole('columnheader', { name: '按当日盈亏排序' })).toHaveAttribute('aria-sort', 'descending')
  const amounts = await table.locator('tbody [data-label="当日盈亏"]').allTextContents()
  const display = page.getByRole('group', { name: '分组展示方式' })
  await display.getByRole('button', { name: '盈亏条形图' }).click()
  await expect(display.getByRole('button', { name: '盈亏条形图' })).toHaveAttribute('aria-pressed', 'true')
  await expect(heatmap).toHaveCount(0)
  await expect(table.locator('tbody [data-label="当日盈亏"]')).toHaveText(amounts)
  await expect(table.getByRole('columnheader', { name: '按当日盈亏排序' })).toHaveAttribute('aria-sort', 'descending')
  await expect(detail).toBeVisible()
  for (const width of [560, 800, 1280, 1600]) {
    await page.setViewportSize({ width, height: 900 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await display.getByRole('button', { name: '热力图', exact: true }).click()
  await expect(tile).toHaveAttribute('aria-expanded', 'true')
})

test('看盘页：首屏是今日工作台', async ({ page }) => {
  await page.goto('/watch')
  await expect(page.getByRole('heading', { name: '看盘', level: 1 })).toBeVisible()
  const today = page.getByRole('region', { name: '组合当日盈亏' })
  await expect(today.getByTestId('watch-today-pnl')).toBeVisible()
  await expect(page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '看盘', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('navigation', { name: '投资视图' })).toHaveCount(0)
  const groups = page.getByRole('region', { name: '分组当日表现' })
  await expect(groups).toBeVisible()
  await expect(groups.getByTestId('strategy-trading-day')).toHaveText(await today.getByTestId('watch-trading-day').innerText())
  await expect(page.getByRole('region', { name: '行情数据状态' })).toHaveCount(0)
  await expect(page.getByLabel('今日估值摘要')).toHaveCount(0)
  await expect(today.getByRole('complementary', { name: '今天需要留意' })).toHaveCount(0)
  await expect(today.getByRole('region', { name: '近 30 日表现' })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: '组合历史收益' })).toHaveCount(0)
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => document.documentElement.dataset.theme = value, theme)
    for (const width of [560, 800, 1280, 1440, 1600, 1920]) {
      await page.setViewportSize({ width, height: 900 })
      await expect.poll(() => today.evaluate((panel) => {
        const chart = panel.querySelector('.watch-chart-panel')!
        return panel.getBoundingClientRect().width - chart.getBoundingClientRect().width
      })).toBeLessThan(4)
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    }
  }
})

test('收益历史：支持预设周期、自定义日期、曲线与收益日历', async ({ page }) => {
  await page.goto('/positions/returns')
  await expect(page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '看盘', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByLabel('看盘视图').getByRole('link', { name: '收益历史' })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByLabel('复盘视图')).toHaveCount(0)
  await expect(page.getByRole('group', { name: '收益查询周期' }).getByRole('button')).toHaveText(['本周', '本月', '今年', '全部', '自定义'])
  await expect(page.getByRole('heading', { name: '组合历史收益' })).toBeVisible()
  await expect(page.getByText('收益金额', { exact: true })).toBeVisible()
  await expect(page.getByText('时间加权收益率', { exact: true })).toBeVisible()
  // 收益率曲线与日历直接显示。
  await expect(page.locator('#history-chart')).toHaveJSProperty('open', true)
  await expandHistorySection(page, '收益率曲线')
  // 图表区按 收益率曲线 / 累计收益曲线 / 资产趋势 三个视图切换，默认收益率曲线（时间加权 + 资金加权）
  const chartTabs = page.getByRole('group', { name: '历史收益图表视图' })
  const chartLegend = page.locator('.history-chart-legend')
  await expect(chartTabs.getByRole('button', { name: '收益率曲线', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(chartLegend.getByText('时间加权', { exact: true })).toBeVisible()
  await expect(chartLegend.getByText('资金加权', { exact: true })).toBeVisible()
  await chartTabs.getByRole('button', { name: '累计收益曲线', exact: true }).click()
  await expect(chartLegend.getByText('累计收益金额', { exact: true })).toBeVisible()
  await expect(page.locator('.history-chart-surface .recharts-responsive-container')).toBeVisible()
  await chartTabs.getByRole('button', { name: '资产趋势', exact: true }).click()
  await expect(chartLegend.getByText('可投资资产', { exact: true })).toBeVisible()
  await expect(page.locator('.history-chart-surface .recharts-responsive-container')).toBeVisible()
  await chartTabs.getByRole('button', { name: '收益率曲线', exact: true }).click()
  // 收益日历直接显示月份、日格和当月合计
  await expect(page.locator('#history-calendar')).toHaveJSProperty('open', true)
  await expandHistorySection(page, '收益日历')
  const calendar = page.locator('.returns-cal')
  await expect(calendar).toBeVisible()
  const monthLabel = calendar.locator('.returns-cal-month')
  await expect(monthLabel).toHaveText(/^\d{4}年\d{1,2}月$/)
  const initialMonth = await monthLabel.textContent()
  await expect(calendar.locator('.returns-cal-amount').first()).toBeVisible()
  const exactDailyAmounts = await calendar.locator('.returns-cal-grid .returns-cal-amount').allTextContents()
  expect(exactDailyAmounts.length).toBeGreaterThan(0)
  for (const text of exactDailyAmounts) {
    expect(text.trim()).not.toMatch(/[万亿]/)
    expect(text.trim()).toMatch(/^[+-]?¥[\d,]+\.\d{2}$/)
  }
  await expect(calendar.getByText('当月收益合计')).toBeVisible()
  await calendar.getByRole('button', { name: '上一月' }).click()
  await expect(monthLabel).not.toHaveText(initialMonth ?? '')
  await calendar.getByRole('button', { name: '下一月' }).click()
  await expect(monthLabel).toHaveText(initialMonth ?? '')
  // 柱状图视图：渲染当月每日收益柱，随后切回日历图
  await calendar.getByRole('button', { name: '柱状图', exact: true }).click()
  await expect(calendar.locator('.recharts-bar-rectangle').first()).toBeVisible()
  await calendar.getByRole('button', { name: '日历图', exact: true }).click()
  // 当日明细：点击有数据的日期弹出明细（含估值状态与当日流水），Esc 关闭
  await calendar.locator('button.returns-cal-cell').filter({ has: page.locator('.returns-cal-amount') }).first().click()
  const dayDialog = page.locator('.returns-day-dialog')
  await expect(dayDialog).toBeVisible()
  await expect(dayDialog.getByText('当日收益金额')).toBeVisible()
  await expect(dayDialog.locator('.returns-day-metrics strong').first()).toHaveText(/^[+-]?¥[\d,]+\.\d{2}$/)
  await expect(dayDialog.getByText('估值状态')).toBeVisible()
  await expect(dayDialog.getByText('当日流水')).toBeVisible()
  await expect(dayDialog.locator('.returns-day-txs li, .returns-day-note').first()).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dayDialog).toBeHidden()
  // 固定已结算的历史周六，避开其他规格新录的待确认基金和当前时区。
  await page.goto('/review/returns?month=2025-03#history-calendar')
  await expect(page).toHaveURL(/\/positions\/returns\?month=2025-03#history-calendar$/)
  await expandHistorySection(page, '收益日历')
  await calendar.locator('button[data-date="2025-03-08"]').click()
  await expect(dayDialog).toBeVisible()
  await expect(dayDialog.getByText(/休市：全部资产沿用/)).toBeVisible()
  await expect(dayDialog.locator('.returns-day-gaps li')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(dayDialog).toBeHidden()
  await page.goto('/positions/returns')
  await expandHistorySection(page, '收益日历')
  // 月收益：年网格 12 格、年份导航（钳制在有收益观察的年份）、点击月份跳回日收益对应月份
  await calendar.getByRole('button', { name: '月收益', exact: true }).click()
  await expect(calendar.locator('.returns-cal-year-grid .returns-cal-month-cell')).toHaveCount(12)
  await expect(calendar.getByText('当年收益合计')).toBeVisible()
  // 夹具的收益观察持续到当前月份：默认年份即最末观察年，下一年禁用
  await expect(calendar.getByRole('button', { name: '下一年' })).toBeDisabled()
  const yearLabel = calendar.locator('.returns-cal-month')
  await expect(yearLabel).toHaveText(/^\d{4}年$/)
  const currentYearLabel = await yearLabel.textContent()
  await calendar.getByRole('button', { name: '上一年' }).click()
  await expect(yearLabel).not.toHaveText(currentYearLabel ?? '')
  await calendar.getByRole('button', { name: '下一年' }).click()
  await expect(yearLabel).toHaveText(currentYearLabel ?? '')
  await calendar.locator('button.returns-cal-month-cell').first().click()
  await expect(calendar.getByRole('button', { name: '日收益', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(calendar.locator('.returns-cal-month')).toHaveText(/^\d{4}年\d{1,2}月$/)
  // 年收益：每个列出的年份都有金额（无收益观察的年份不进入列表），随后切回日收益
  await calendar.getByRole('button', { name: '年收益', exact: true }).click()
  await expect(calendar.locator('.returns-cal-year-row').first()).toBeVisible()
  await expect(calendar.getByText('累计收益合计')).toBeVisible()
  const yearAmounts = await calendar.locator('.returns-cal-year-row .returns-cal-amount').allTextContents()
  expect(yearAmounts.length).toBeGreaterThan(0)
  for (const text of yearAmounts) {
    expect(text.trim()).not.toBe('—')
    expect(text.trim()).not.toMatch(/[万亿]/)
    expect(text.trim()).toMatch(/^[+-]?¥[\d,]+\.\d{2}$/)
  }
  await calendar.getByRole('button', { name: '日收益', exact: true }).click()
  await page.getByRole('button', { name: '今年', exact: true }).click()
  await expect(page.getByRole('button', { name: '今年', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: '自定义', exact: true }).click()
  await expect(page.getByLabel('开始日期')).toBeVisible()
  await expect(page.getByLabel('结束日期')).toBeVisible()
  await expect(page.getByRole('button', { name: '查询', exact: true })).toBeVisible()
  await page.setViewportSize({ width: 1280, height: 800 })
  await expect(page.getByRole('heading', { name: '组合历史收益' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('收益历史：最近交易日与看盘使用同一天的组合收益', async ({ page }) => {
  await page.goto('/watch')
  const watchDay = await page.getByTestId('watch-trading-day').getAttribute('datetime')
  const watchAmountText = await page.getByTestId('watch-today-pnl').getAttribute('data-amount')
  expect(watchAmountText).not.toBeNull()

  await page.goto('/positions/returns')
  await expandHistorySection(page, '收益日历')
  const today = page.getByTestId('returns-calendar-today')
  await expect(today).toBeVisible()
  await expect(today).toHaveAttribute('data-date', watchDay!)
  const calendarAmountText = await today.getAttribute('data-amount')
  expect(calendarAmountText).not.toBeNull()
  expect(Number(calendarAmountText)).toBeCloseTo(Number(watchAmountText), 2)

  const response = await page.request.get(`/api/mobile/returns-calendar?month=${watchDay!.slice(0, 7)}`)
  expect(response.ok()).toBe(true)
  const calendar = await response.json()
  const mobileDay = calendar.days.find((day: { date: string }) => day.date === watchDay)
  expect(mobileDay?.pnl).toBeCloseTo(Number(watchAmountText), 2)

  await today.click()
  const dialog = page.locator('.returns-day-dialog')
  await expect(dialog.getByText(/实时估算|部分估值|已结算/).first()).toBeVisible()
})

test('收益日历：待确认基金在成交净值日不标缺口，跨净值日交易日标虚线且周末仍可查看明细', async ({ page }) => {
  const db = new PrismaClient({ datasourceUrl: `file:${path.resolve('prisma/e2e.db')}` })
  let pendingId: string | undefined
  try {
    const { familyId } = await db.member.findFirstOrThrow({ where: { user: { email: 'e2e@test.local' } } })
    const asset = await db.asset.findFirstOrThrow({ where: { familyId, symbol: '110022' } })
    const account = await db.account.findFirstOrThrow({ where: { familyId, name: '天天基金' } })
    const pending = await db.transaction.create({ data: {
      familyId, assetId: asset.id, accountId: account.id, type: 'BUY', amount: 100,
      occurredAt: new Date('2025-03-07T02:00:00Z'), navDate: new Date('2025-03-06T16:00:00Z'), navSource: 'PENDING',
    } })
    pendingId = pending.id

    await page.goto('/positions/returns?month=2025-03#history-calendar')
    await expandHistorySection(page, '收益日历')
    const friday = page.locator('button[data-date="2025-03-07"]')
    await expect(friday).not.toHaveCSS('border-top-style', 'dashed')
    const monday = page.locator('button[data-date="2025-03-10"]')
    await expect(monday).toHaveCSS('border-top-style', 'dashed')
    await expect(monday).toHaveAttribute('title', /易方达消费行业/)
    for (const date of ['2025-03-08', '2025-03-09']) {
      const weekend = page.locator(`button[data-date="${date}"]`)
      await expect(weekend).toHaveAccessibleName(/无收益观察，无新估值/)
      await expect(weekend).not.toHaveCSS('border-top-style', 'dashed')
    }
    await page.locator('button[data-date="2025-03-08"]').click()
    await expect(page.locator('.returns-day-gaps li')).toHaveText(['易方达消费行业缺少官方估值'])
  } finally {
    if (pendingId) await db.transaction.delete({ where: { id: pendingId } })
    await db.$disconnect()
  }
})

test('收益历史：基准指数可选（沪深300/上证指数/创业板指/科创50）', async ({ page }) => {
  await page.goto('/positions/returns')
  const group = page.getByRole('group', { name: '基准指数' })
  await expect(group.getByRole('button', { name: '沪深300', exact: true })).toBeVisible()
  await expect(group.getByRole('button', { name: '上证指数', exact: true })).toBeVisible()
  await expect(group.getByRole('button', { name: '创业板指', exact: true })).toBeVisible()
  await expect(group.getByRole('button', { name: '科创50', exact: true })).toBeVisible()
  await page.locator('#history-evidence > summary').click()
  // 默认沪深300；切换后指标格与选中态同步
  await expect(page.getByText('同期沪深300', { exact: true })).toBeVisible()
  await group.getByRole('button', { name: '科创50', exact: true }).click()
  await expect(page.getByText('同期科创50', { exact: true })).toBeVisible()
  await expect(group.getByRole('button', { name: '科创50', exact: true })).toHaveAttribute('aria-pressed', 'true')
})

test('资产登记：华为股票使用独立长期资产分类', async ({ page }) => {
  await page.goto('/accounts?view=assets')
  await page.getByLabel('类别').selectOption('HUAWEI_STOCK')
  await expect(page.getByText('固定使用手动估值')).toBeVisible()
  await expect(page.getByLabel('手动估值（不接入行情源）')).toHaveCount(0)
})

test('目标测算：默认回答达成时间、所需投入与三档结果', async ({ page }) => {
  await page.goto('/goals')
  await expect(page.getByRole('heading', { name: '目标测算' })).toBeVisible()
  await expect(page.getByText('可用于目标的当前资产')).toBeVisible()
  await expect(page.getByText('按当前投入预计达成')).toBeVisible()
  await expect(page.getByText('目标日所需月投入')).toBeVisible()
  await expect(page.getByText('较低情景 · P10')).toBeVisible()
  await expect(page.getByText('中位情景 · P50')).toBeVisible()
  await expect(page.getByText('较高情景 · P90')).toBeVisible()
  await expect(page.getByRole('heading', { name: '本金与收益构成' })).toBeVisible()
  await expect(page.getByText('计划成功率')).toHaveCount(0)
  await expect(page.getByText('Coast FIRE')).toHaveCount(0)
  await expect(page.getByText('高级：退休压力测试与收支证据')).toBeVisible()
})

test('目标测算：编辑目标弹窗（Esc / 遮罩关闭，焦点归还）', async ({ page }) => {
  await page.goto('/goals')
  const trigger = page.getByRole('button', { name: '编辑计划', exact: true })
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: '编辑目标' })
  await expect(dialog).toBeVisible()
  // 打开后焦点进入弹窗内部
  const focusInside = await page.evaluate(() => {
    const dlg = document.querySelector('dialog.goal-dialog')
    return dlg != null && (dlg === document.activeElement || dlg.contains(document.activeElement))
  })
  expect(focusInside).toBe(true)
  // Esc 关闭，焦点归还触发按钮
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(trigger).toBeFocused()
  // 再次打开，点击遮罩关闭
  await trigger.click()
  await expect(dialog).toBeVisible()
  await page.mouse.click(10, 10)
  await expect(dialog).toBeHidden()
})

test('审计页：哈希链完整', async ({ page }) => {
  await page.goto('/audit')
  await expect(page.getByRole('heading', { level: 1, name: '审计记录' })).toBeVisible()
  await expect(page.getByText('审计日志')).toBeVisible()
  await expect(page.getByText('哈希链完整', { exact: true })).toBeVisible()
  await expect(page.getByRole('navigation', { name: '数据治理视图' }).getByRole('link', { name: '审计记录' })).toHaveAttribute('aria-current', 'page')
})

test('导航：⌘K 支持 ↑↓/Enter，面包屑可点击并显示实体名', async ({ page }) => {
  // ⌘K 键盘模型：过滤后 ↑↓ 移动激活项，Enter 跳转
  await page.goto('/positions')
  const trigger = page.getByRole('button', { name: '打开页面搜索' })
  const search = page.getByLabel('搜索页面')
  // SSR 已显示按钮时监听器可能尚未挂载，先验证搜索可交互且 Escape 从全局监听器关闭它。
  await trigger.click()
  await expect(search).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  await expect(search).toBeHidden()

  await page.keyboard.press('Control+k')
  await expect(search).toBeFocused()
  await expect(search).toHaveAttribute('role', 'combobox')
  await search.fill('复盘')
  const first = await search.getAttribute('aria-activedescendant')
  expect(first).toBeTruthy()
  await page.keyboard.press('ArrowDown')
  const second = await search.getAttribute('aria-activedescendant')
  expect(second).not.toBe(first)
  await expect(page.locator('#command-listbox a.is-active')).toHaveCount(1)
  await page.keyboard.press('ArrowUp')
  await expect(search).toHaveAttribute('aria-activedescendant', first!)
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/review/)

  // 面包屑：父级可点击 + 详情页显示实体名
  await page.goto('/positions')
  await page.locator('tbody a').first().click()
  await expect(page).toHaveURL(/\/positions\/.+/)
  const crumbs = page.getByRole('navigation', { name: '面包屑' })
  await expect(crumbs.getByRole('link', { name: '家庭财富' })).toHaveAttribute('href', '/')
  await expect(crumbs.locator('.terminal-breadcrumb-entity')).not.toBeEmpty()
  await crumbs.getByRole('link', { name: '资产' }).click()
  await expect(page).toHaveURL(/\/positions$/)

  // 侧栏：主导航按家庭任务收敛，低频治理入口由命令面板承载
  await expect(page.getByRole('region', { name: '家庭工作台' })).toBeVisible()
  await page.goto('/transactions/imports')
  await expect(page.getByRole('navigation', { name: '主导航' }).locator('.terminal-nav-item[aria-current="page"]')).toHaveCount(1)
  await expect(page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '记录', exact: true })).toHaveAttribute('aria-current', 'page')
})

test('目标测算：作为一级任务保留，并可从命令面板进入', async ({ page }) => {
  await page.goto('/')
  const nav = page.getByRole('navigation', { name: '主导航' })
  await expect(nav.getByRole('link', { name: 'FIRE' })).toHaveCount(0)
  await expect(nav.getByRole('link', { name: '目标' })).toHaveAttribute('href', '/goals')
  await page.keyboard.press('Control+k')
  const search = page.getByLabel('搜索页面')
  await search.fill('目标测算')
  await page.getByRole('option', { name: /^目标/ }).click()
  await expect(page).toHaveURL(/\/goals/)
  await expect(page.getByRole('heading', { name: '目标测算' })).toBeVisible()
})

test('市场温度计：展示 10Y 美债与美元指数读数及宏观风向解读', async ({ page }) => {
  await page.goto('/thermometer')
  await expect(page.getByRole('heading', { name: '市场温度计', level: 1 })).toBeVisible()
  const macro = page.getByRole('region', { name: '宏观水位与趋势风向解读' })
  await expect(macro).toBeVisible()
  await expect(macro.getByText('10Y 美债收益率')).toBeVisible()
  await expect(macro.getByText('美元指数 DXY')).toBeVisible()
  await expect(macro.getByText('纳指100 · 200日线')).toBeVisible()
  await expect(macro.getByText('4.32%')).toBeVisible()
  await expect(macro.getByText('104.50')).toBeVisible()
  await expect(macro.getByText('节奏参考')).toBeVisible()
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  }
})
