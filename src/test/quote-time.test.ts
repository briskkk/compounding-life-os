import { describe, expect, it } from 'vitest'
import { dateKeyAt } from '@/lib/engine/watch-market'
import { simulatedProvider } from '@/lib/market'
import { exchangeBarAfterClose, exchangeTimeToIso, marketQuoteFreshness } from '@/lib/market/quote-time'
import { parseSinaUsSessionTime } from '@/lib/market/sina'

describe('行情时间与新鲜度语义', () => {
  it('美股感恩节休市，次日 13:00 美东提前收盘', () => {
    expect(marketQuoteFreshness('US', '2026-11-25T21:00:00Z', '2026-11-25', new Date('2026-11-26T17:00:00Z'))).toBe('CLOSED')
    expect(exchangeBarAfterClose('US', '2026-11-27', new Date('2026-11-27T17:59:59Z'))).toBe(false)
    expect(exchangeBarAfterClose('US', '2026-11-27', new Date('2026-11-27T18:00:00Z'))).toBe(true)
    expect(exchangeBarAfterClose('US', '2026-11-25', new Date('2026-11-25T20:59:59Z'))).toBe(false)
  })

  it('按市场时区把 A/H/美股源时间转换为无歧义 ISO', () => {
    expect(exchangeTimeToIso('20260824110000', 'CN_A')).toBe('2026-08-24T03:00:00.000Z')
    expect(exchangeTimeToIso('2026/08/24 11:00:00', 'HK')).toBe('2026-08-24T03:00:00.000Z')
    expect(exchangeTimeToIso('2026-08-21 16:00:01', 'US')).toBe('2026-08-21T20:00:01.000Z')
  })

  it('交易时段内仅把 15 分钟内的同日数据标为实时', () => {
    const receivedAt = new Date('2026-08-24T03:05:00.000Z')
    expect(marketQuoteFreshness('CN_A', '2026-08-24T03:00:00.000Z', '2026-08-24', receivedAt)).toBe('LIVE')
    expect(marketQuoteFreshness('CN_A', '2026-08-24T02:45:00.000Z', '2026-08-24', receivedAt)).toBe('DELAYED')
    expect(marketQuoteFreshness('CN_A', '2026-08-24T02:30:00.000Z', '2026-08-24', receivedAt)).toBe('STALE')
    expect(marketQuoteFreshness('CN_A', '2026-08-21T07:00:00.000Z', '2026-08-21', receivedAt)).toBe('STALE')
  })

  it('港股上午盘延至 12:00，11:30–12:00 仍判 LIVE，12:00–13:00 午休判 CLOSED', () => {
    expect(marketQuoteFreshness('HK', '2026-08-24T03:40:00.000Z', '2026-08-24', new Date('2026-08-24T03:45:00.000Z'))).toBe('LIVE')
    expect(marketQuoteFreshness('HK', '2026-08-24T04:00:00.000Z', '2026-08-24', new Date('2026-08-24T04:15:00.000Z'))).toBe('CLOSED')
  })

  it('新浪美股常规时段美东时间解析（含 12 小时制与跨年）', () => {
    expect(parseSinaUsSessionTime('Dec 09 04:00PM EST', '2026', '2026-12-10 19:11:35')).toBe('2026-12-09 16:00:00')
    expect(parseSinaUsSessionTime('Aug 21 12:30PM EDT', '2026', '2026-08-22 00:31:00')).toBe('2026-08-21 12:30:00')
    expect(parseSinaUsSessionTime('Dec 31 04:00PM EST', '2027', '2027-01-01 06:00:00')).toBe('2026-12-31 16:00:00')
    expect(parseSinaUsSessionTime('', '2026', '2026-12-10 19:11:35')).toBeNull()
  })

  it('休市时最近收盘价标为 CLOSED，无法证明时标为 UNKNOWN', () => {
    const afterClose = new Date('2026-08-24T08:30:00.000Z')
    expect(marketQuoteFreshness('HK', '2026-08-24T08:00:00.000Z', '2026-08-24', afterClose)).toBe('CLOSED')
    expect(marketQuoteFreshness('US', null, '2026-08-24', afterClose)).toBe('UNKNOWN')
  })

  it('模拟报价携带对应市场的交易日，供今日收益口径对齐', async () => {
    const cn = await simulatedProvider.quote('510300')
    const cnAgain = await simulatedProvider.quote('510300')
    const us = await simulatedProvider.quote('USAAPL')

    expect(cn.tradingDate).toBe(dateKeyAt(new Date(cn.asOf), 'Asia/Shanghai'))
    expect(us.tradingDate).toBe(dateKeyAt(new Date(us.asOf), 'America/New_York'))
    expect(cnAgain.price).toBe(cn.price)
    expect(cnAgain.prevClose).toBe(cn.prevClose)
  })
})
