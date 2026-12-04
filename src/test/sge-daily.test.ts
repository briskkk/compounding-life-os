import { describe, expect, it, vi } from 'vitest'
import { sgeDailyProvider } from '@/lib/market/sge-daily'

function dailyPage(rows: string, pages: number) {
  return new Response(`<table><thead><tr><th>收盘价</th></tr></thead><tbody>${rows}</tbody></table>
    <script>var totalPage=${pages};</script>`)
}

function row(date: string, contract: string, close: string) {
  return `<tr><!-- <td>1</td> --><td>${date}</td><td>${contract}</td><td>779.00</td>
    <td>791.00</td><td>776.02</td><td>${close}</td><td>12.2</td><td>1.58%</td><td>784.56</td></tr>`
}

describe('上金所官方日线', () => {
  it('按 Au99.99 分页抓取真实收盘价，过滤其他合约和无效价格', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(dailyPage(
        row('2026-12-03', 'iAu99.99', '800.00') + row('2026-12-03', 'Au99.99', '786.00')
        + row('2026-12-02', 'Au99.99', '0'),
        2,
      ))
      .mockResolvedValueOnce(dailyPage(row('2026-11-02', 'Au99.99', '784.00'), 2))
    try {
      const bars = await sgeDailyProvider.history('AU999', new Date('2026-11-01'), new Date('2026-12-03'))
      expect(bars).toEqual([
        { date: new Date('2026-11-02'), close: 784, open: 779, high: 791, low: 776.02 },
        { date: new Date('2026-12-03'), close: 786, open: 779, high: 791, low: 776.02 },
      ])
      expect(fetchMock.mock.calls.map(([url]) => {
        const query = new URL(String(url)).searchParams
        return [query.get('inst_ids'), query.get('start_date'), query.get('end_date'), query.get('p')]
      })).toEqual([
        ['Au99.99', '2026-11-01', '2026-12-03', '1'],
        ['Au99.99', '2026-11-01', '2026-12-03', '2'],
      ])
    } finally {
      fetchMock.mockRestore()
    }
  })

  it('后续页请求失败时拒绝整批，避免把不完整区间当作正式覆盖', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(dailyPage(row('2026-12-03', 'Au99.99', '786'), 2))
      .mockResolvedValueOnce(new Response('unavailable', { status: 503 }))
    try {
      await expect(sgeDailyProvider.history('AU9999', new Date('2026-11-01'), new Date('2026-12-03')))
        .rejects.toThrow('上金所每日行情响应异常 503')
    } finally {
      fetchMock.mockRestore()
    }
  })
})
