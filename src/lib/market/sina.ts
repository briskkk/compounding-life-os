// 新浪行情源：A 股 / 港股 / 美股报价（hq.sinajs.cn，需 Referer）+ A 股日 K
// 报文为 GBK 编码，仅解析数值字段；字段位置已按真实报文校准
import type { Bar, MarketDataProvider, QuoteData } from './provider'
import { parseSymbol, toSinaCode, type MarketRoute } from './symbols'
import { exchangeTimeToIso, marketQuoteFreshness } from './quote-time'
import { sgeSessionDate } from '@/lib/engine/sge-session'

const HEADERS = { Referer: 'https://finance.sina.com.cn' }

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(8000), cache: 'no-store' })
  if (!res.ok) throw new Error(`新浪源响应异常 ${res.status}`)
  return res.text()
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
}

/**
 * 解析新浪美股报文中的常规交易时段美东时间（f[25]，如 "Dec 09 04:00PM EST"）→ "YYYY-MM-DD HH:mm:00"。
 * f[3] 是北京时间更新时刻（含盘前/盘后），而 f[1] 现价对应常规时段，不能直接把 f[3] 当美东交易日。
 */
export function parseSinaUsSessionTime(
  regularTime: string | undefined,
  yearField: string | undefined,
  beijingTime: string | undefined,
): string | null {
  const m = regularTime?.trim().match(/^([A-Za-z]{3})\s+(\d{1,2})\s+(\d{1,2}):(\d{2})(AM|PM)\s+E[SD]T$/i)
  if (!m) return null
  const month = MONTHS[m[1].toLowerCase()]
  const day = Number(m[2])
  let hour = Number(m[3])
  const minute = Number(m[4])
  const ampm = m[5].toUpperCase()
  if (!month || day < 1 || day > 31 || hour < 1 || hour > 12 || minute < 0 || minute > 59) return null
  if (ampm === 'AM') hour = hour === 12 ? 0 : hour
  else hour = hour === 12 ? 12 : hour + 12

  const bjMatch = beijingTime?.trim().match(/^(\d{4})-(\d{2})-\d{2}/)
  let year = yearField && /^\d{4}$/.test(yearField.trim())
    ? Number(yearField.trim())
    : bjMatch ? Number(bjMatch[1]) : NaN
  if (!Number.isFinite(year)) return null
  // 跨年瞬间（北京 1 月初，美东仍为 12 月末）
  if (bjMatch && Number(bjMatch[2]) === 1 && month === 12 && year === Number(bjMatch[1])) year -= 1
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')} ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00`
}

export const sinaProvider: MarketDataProvider = {
  label: 'SINA',

  async quote(symbol: string, route: MarketRoute = 'AUTO'): Promise<QuoteData> {
    const receivedAt = new Date()
    const parsed = parseSymbol(symbol, route)
    const code = toSinaCode(parsed)
    if (!code) throw new Error(`新浪源不支持：${symbol}`)
    const text = await fetchText(`https://hq.sinajs.cn/list=${code}`)
    const payload = text.split('="')[1] ?? ''
    const f = payload.split(',')
    let price = NaN
    let prevClose = NaN
    if (parsed.market === 'SGE') {
      // gds_AU9999：最新价, …, 时间, 昨收, …, 日期。昨收在第 8 项，与黄金延期报文不同。
      price = Number(f[0])
      prevClose = Number(f[7])
    } else if (parsed.market === 'CN_A' || parsed.market === 'INDEX') {
      // 名称,今开,昨收,现价,…
      price = Number(f[3])
      prevClose = Number(f[2])
    } else if (parsed.market === 'HK') {
      // 英文名,中文名,今开,昨收,最高,最低,现价,…
      price = Number(f[6])
      prevClose = Number(f[3])
    } else if (parsed.market === 'US') {
      // 名称,现价,涨跌幅,时间,涨跌,…（无昨收字段，由现价−涨跌反推）
      price = Number(f[1])
      const change = Number(f[4])
      if (Number.isFinite(price) && Number.isFinite(change)) prevClose = price - change
    }
    if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(prevClose) || prevClose <= 0) {
      throw new Error(`新浪源报价解析失败：${symbol}`)
    }
    const rawTime = parsed.market === 'SGE'
      ? `${f[12] ?? ''} ${f[6] ?? ''}`.trim()
      : parsed.market === 'CN_A' || parsed.market === 'INDEX'
        ? `${f[30] ?? ''} ${f[31] ?? ''}`.trim()
        : parsed.market === 'HK'
          ? `${f[17] ?? ''} ${f[18] ?? ''}`.trim()
          : parsed.market === 'US'
            ? parseSinaUsSessionTime(f[25], f[29], f[3]) ?? ''
            : ''
    const exchangeAsOf = exchangeTimeToIso(rawTime, parsed.market)
    const tradingDate = parsed.market === 'SGE'
      ? exchangeAsOf && sgeSessionDate(new Date(exchangeAsOf))
      : rawTime.replaceAll('/', '-').match(/^(\d{4}-\d{2}-\d{2})/)?.[1] ?? null
    const suspended = parsed.market === 'CN_A' && Number(f[1]) === 0 && Number(f[8]) === 0
    return {
      symbol,
      price,
      prevClose,
      changePct: price / prevClose - 1,
      asOf: exchangeAsOf ?? receivedAt.toISOString(),
      receivedAt: receivedAt.toISOString(),
      tradingDate: tradingDate ?? undefined,
      ...(suspended ? { suspended: true } : {}),
      source: 'SINA',
      kind: 'MARKET',
      freshness: marketQuoteFreshness(parsed.market, exchangeAsOf, tradingDate, receivedAt),
    }
  },

  async history(symbol: string, from: Date, to: Date, route: MarketRoute = 'AUTO'): Promise<Bar[]> {
    const parsed = parseSymbol(symbol, route)
    if (parsed.market !== 'CN_A' && parsed.market !== 'INDEX') throw new Error(`新浪源历史仅覆盖 A 股/指数：${symbol}`)
    const code = toSinaCode(parsed)
    const days = Math.min(1023, Math.ceil((to.getTime() - from.getTime()) / 86400000) + 10)
    const text = await fetchText(
      `https://quotes.sina.cn/cn/api/jsonp_v2.php/var%20_x=/CN_MarketDataService.getKLineData?symbol=${code}&scale=240&ma=no&datalen=${days}`,
    )
    const start = text.indexOf('([')
    const end = text.lastIndexOf('])')
    if (start < 0 || end < 0) throw new Error(`新浪源 K 线解析失败：${symbol}`)
    const rows = JSON.parse(text.slice(start + 1, end + 1)) as { day: string; close: string }[]
    if (rows.length === 0) throw new Error(`新浪源无 K 线：${symbol}`)
    const out: Bar[] = []
    for (const r of rows) {
      const date = new Date(`${r.day}T00:00:00Z`)
      const close = Number(r.close)
      if (Number.isFinite(close) && date >= from && date <= to) out.push({ date, close })
    }
    return out
  },
}
