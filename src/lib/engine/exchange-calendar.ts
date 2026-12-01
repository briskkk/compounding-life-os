// Regular securities sessions from published exchange calendars. Uncovered weekdays stay unknown.
const NYSE_CLOSED = new Set([
  '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19',
  '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
  '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31', '2027-06-18',
  '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24',
  '2028-01-17', '2028-02-21', '2028-04-14', '2028-05-29', '2028-06-19',
  '2028-07-04', '2028-09-04', '2028-11-23', '2028-12-25',
])
const NYSE_EARLY = new Set(['2026-11-27', '2026-12-24', '2027-11-26', '2028-07-03', '2028-11-24'])

// HKEX securities schedules CT/063/24, CT/075/25, CT/077/26.
const HKEX_CLOSED = new Set([
  '2025-01-01', '2025-01-29', '2025-01-30', '2025-01-31', '2025-04-04', '2025-04-18', '2025-04-21',
  '2025-05-01', '2025-05-05', '2025-07-01', '2025-10-01', '2025-10-07', '2025-10-29', '2025-12-25', '2025-12-26',
  '2026-01-01', '2026-02-17', '2026-02-18', '2026-02-19', '2026-04-03', '2026-04-06', '2026-04-07',
  '2026-05-01', '2026-05-25', '2026-06-19', '2026-07-01', '2026-10-01', '2026-10-19', '2026-12-25',
  '2027-01-01', '2027-02-08', '2027-02-09', '2027-03-26', '2027-03-29', '2027-04-05',
  '2027-05-13', '2027-06-09', '2027-07-01', '2027-09-16', '2027-10-01', '2027-10-08', '2027-12-27',
])
const HKEX_EARLY = new Set([
  '2025-01-28', '2025-12-24', '2025-12-31',
  '2026-02-16', '2026-12-24', '2026-12-31',
  '2027-02-05', '2027-12-24', '2027-12-31',
])

export function publishedExchangeClosure(market: string, day: string): boolean {
  return (market === 'US' && NYSE_CLOSED.has(day)) || (market === 'HK' && HKEX_CLOSED.has(day))
}

/** Local time at which a daily bar can contain the entire regular session. */
export function exchangeCloseMinutes(market: string, day: string): number | null {
  if (market === 'US') return (NYSE_EARLY.has(day) ? 13 : 16) * 60
  if (market === 'HK') return (HKEX_EARLY.has(day) ? 12 : 16) * 60 + 10
  if (market === 'CN_A' || market === 'INDEX') return 15 * 60
  if (market === 'SGE') return 15 * 60 + 30
  return null
}
