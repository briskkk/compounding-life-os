import { describe, expect, it } from 'vitest'
import { parseYahooIndexHistoryOnDate } from '@/lib/market/yahoo'

describe('parseYahooIndexHistoryOnDate', () => {
  const sampleJson = {
    chart: {
      result: [
        {
          timestamp: [
            Math.floor(new Date('2026-12-01T21:00:00Z').getTime() / 1000),
            Math.floor(new Date('2026-12-02T21:00:00Z').getTime() / 1000),
            Math.floor(new Date('2026-12-04T21:00:00Z').getTime() / 1000),
          ],
          indicators: {
            quote: [
              { close: [6000, 6060, 6120] },
            ],
          },
        },
      ],
    },
  }

  it('extracts exact trading day close and previous close', () => {
    const quote = parseYahooIndexHistoryOnDate(sampleJson, '^GSPC', '2026-12-02', 'America/New_York')
    expect(quote).not.toBeNull()
    expect(quote!.tradingDate).toBe('2026-12-02')
    expect(quote!.price).toBe(6060)
    expect(quote!.prevClose).toBe(6000)
    expect(quote!.changePct).toBeCloseTo(0.01, 6)
  })

  it('falls back to latest prior trading day when market was closed on target date', () => {
    const quote = parseYahooIndexHistoryOnDate(sampleJson, '^GSPC', '2026-12-03', 'America/New_York')
    expect(quote).not.toBeNull()
    expect(quote!.tradingDate).toBe('2026-12-02')
    expect(quote!.price).toBe(6060)
  })

  it('returns null when no bar exists on or before target date', () => {
    const quote = parseYahooIndexHistoryOnDate(sampleJson, '^GSPC', '2026-11-30', 'America/New_York')
    expect(quote).toBeNull()
  })
})
