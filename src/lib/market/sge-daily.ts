import type { Bar, MarketDataProvider } from './provider'
import { isSgeGoldSymbol } from './gold'

const DAILY_MARKET_URL = 'https://www.sge.com.cn/sjzx/quotation_daily_new'
const FIRST_DAILY_DATE = '2024-01-01'
const GOLD_CONTRACT = 'Au99.99'
const PAGE_SIZE = 20
const DAY_MS = 86_400_000

function parseDailyPage(html: string, start: string, end: string) {
  const totalPages = Number(html.match(/\bvar\s+totalPage\s*=\s*(\d+)/)?.[1])
  const tables = html.replace(/<!--[\s\S]*?-->/g, '').match(/<table\b[^>]*>[\s\S]*?<\/table>/gi) ?? []
  const table = tables.find((item) => /<th\b[^>]*>\s*收盘价\s*<\/th>/.test(item))
  if (!table || !Number.isSafeInteger(totalPages)) throw new Error('上金所每日行情表格式异常')

  const bars: Bar[] = []
  for (const [, row] of table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const [day, contract, open, high, low, close] = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)]
      .map(([, value]) => value.trim())
    if (contract !== GOLD_CONTRACT || !day || day < start || day > end) continue
    const date = new Date(`${day}T00:00:00Z`)
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day) continue
    const prices = [close, open, high, low].map(Number)
    if (prices.some((price) => !Number.isFinite(price) || price <= 0)) continue
    const [closingPrice, openingPrice, highestPrice, lowestPrice] = prices
    bars.push({ date, close: closingPrice, open: openingPrice, high: highestPrice, low: lowestPrice })
  }
  return { bars, totalPages }
}

export const sgeDailyProvider: MarketDataProvider = {
  label: 'SGE-DAILY',
  async quote(symbol) {
    throw new Error(`上金所每日行情不提供实时报价：${symbol}`)
  },
  async history(symbol, from, to) {
    if (!isSgeGoldSymbol(symbol)) throw new Error(`上金所每日行情不支持：${symbol}`)
    const fromDay = from.toISOString().slice(0, 10)
    const start = fromDay < FIRST_DAILY_DATE ? FIRST_DAILY_DATE : fromDay
    const end = to.toISOString().slice(0, 10)
    if (start > end) return []

    const maxPages = Math.ceil(((Date.parse(end) - Date.parse(start)) / DAY_MS + 1) / PAGE_SIZE)
    const bars = new Map<number, Bar>()
    const url = new URL(DAILY_MARKET_URL)
    url.search = new URLSearchParams({ start_date: start, end_date: end, inst_ids: GOLD_CONTRACT }).toString()
    let pageCount = 1
    for (let page = 1; page <= pageCount; page += 1) {
      url.searchParams.set('p', String(page))
      const response = await fetch(url.toString(), { signal: AbortSignal.timeout(8000), cache: 'no-store' })
      if (!response.ok) throw new Error(`上金所每日行情响应异常 ${response.status}`)
      const result = parseDailyPage(await response.text(), start, end)
      if (result.totalPages > maxPages || (page > 1 && result.totalPages !== pageCount)) {
        throw new Error('上金所每日行情分页异常')
      }
      pageCount = result.totalPages
      for (const bar of result.bars) bars.set(bar.date.getTime(), bar)
    }
    return [...bars.values()].sort((a, b) => a.date.getTime() - b.date.getTime())
  },
}
