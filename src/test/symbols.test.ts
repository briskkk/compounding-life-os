import { describe, expect, it, afterEach, vi } from 'vitest'
import { parseSymbol, toTencentCode, toTencentKlineCode, toSinaCode } from '@/lib/market/symbols'
import { secidFor } from '@/lib/market/eastmoney-kline'
import { parseFundName, parseTencentName } from '@/lib/market/lookup'
import { providerChain, providerLabelsFor, simulatedAllowed, quoteSmart, historySmart } from '@/lib/market'

describe('多市场代码解析', () => {
  it('A 股 / 场内 ETF', () => {
    expect(parseSymbol('600519')).toEqual({ market: 'CN_A', code: '600519' })
    expect(parseSymbol('300750')).toEqual({ market: 'CN_A', code: '300750' })
    expect(parseSymbol('510300')).toEqual({ market: 'CN_A', code: '510300' })
    expect(parseSymbol('600519').market).toBe('CN_A')
  })

  it('场外基金（11/16 开头）', () => {
    expect(parseSymbol('110022')).toEqual({ market: 'FUND', code: '110022' })
    expect(parseSymbol('160119')).toEqual({ market: 'FUND', code: '160119' })
  })

  it('同一 LOF 代码按资产登记口径区分场内成交价与场外净值', () => {
    expect(parseSymbol('161128').market).toBe('FUND')
    expect(parseSymbol('161128', 'EXCHANGE')).toEqual({ market: 'CN_A', code: '161128' })
    expect(toTencentCode(parseSymbol('161128', 'EXCHANGE'))).toBe('sz161128')
    expect(toSinaCode(parseSymbol('161128', 'EXCHANGE'))).toBe('sz161128')
    expect(secidFor('161128', 'EXCHANGE')).toBe('0.161128')
    expect(parseSymbol('161128', 'FUND').market).toBe('FUND')
  })

  it('港股 / 美股前缀', () => {
    expect(parseSymbol('HK00700')).toEqual({ market: 'HK', code: '00700' })
    expect(parseSymbol('hk00700')).toEqual({ market: 'HK', code: '00700' })
    expect(parseSymbol('USAAPL')).toEqual({ market: 'US', code: 'AAPL' })
    expect(parseSymbol('USBRK.B')).toEqual({ market: 'US', code: 'BRK.B' })
  })

  it('非标代码 → OTHER（回落模拟源）', () => {
    expect(parseSymbol('HUAWEI-ESOP').market).toBe('OTHER')
    expect(parseSymbol('CASH-CNY').market).toBe('OTHER')
    expect(parseSymbol('JEWELRY').market).toBe('OTHER')
  })

  it('上金所 Au99.99 归入 SGE，别名共用 AU9999', () => {
    expect(parseSymbol('AU9999')).toEqual({ market: 'SGE', code: 'AU9999' })
    expect(parseSymbol('au99.99')).toEqual({ market: 'SGE', code: 'AU9999' })
    expect(parseSymbol('AU999')).toEqual({ market: 'SGE', code: 'AU9999' })
    expect(toSinaCode(parseSymbol('AU9999'))).toBe('gds_AU9999')
    expect(toTencentCode(parseSymbol('AU9999'))).toBeNull()
    expect(secidFor('AU9999')).toBe('118.AU9999')
  })

  it('指数代码（交易所前缀 + 6 位数字）→ INDEX，不回落模拟源', () => {
    expect(parseSymbol('sh000300').market).toBe('INDEX')
    expect(parseSymbol('SZ399006').market).toBe('INDEX')
    expect(parseSymbol('sh000688').code).toBe('sh000688')
    expect(toTencentCode(parseSymbol('sh000300'))).toBe('sh000300')
    expect(toTencentKlineCode(parseSymbol('sz399006'))).toBe('sz399006')
    expect(toSinaCode(parseSymbol('sh000001'))).toBe('sh000001')
  })

  it('各源代码映射', () => {
    expect(toTencentCode(parseSymbol('600519'))).toBe('sh600519')
    expect(toTencentCode(parseSymbol('300750'))).toBe('sz300750')
    expect(toTencentCode(parseSymbol('159915'))).toBe('sz159915')
    expect(toTencentCode(parseSymbol('001979'))).toBe('sz001979')
    expect(toTencentCode(parseSymbol('510300'))).toBe('sh510300')
    expect(toTencentCode(parseSymbol('HK00700'))).toBe('hk00700')
    expect(toTencentCode(parseSymbol('USAAPL'))).toBe('usAAPL')
    expect(toTencentKlineCode(parseSymbol('USAAPL'))).toBe('usAAPL.OQ')
    expect(toTencentKlineCode(parseSymbol('USBRK.B'))).toBe('usBRK.B')
    expect(toSinaCode(parseSymbol('600519'))).toBe('sh600519')
    expect(toSinaCode(parseSymbol('HK00700'))).toBe('rt_hk00700')
    expect(toSinaCode(parseSymbol('USAAPL'))).toBe('gb_aapl')
    expect(toSinaCode(parseSymbol('CASH-CNY'))).toBeNull()
  })
})

describe('行情源优先级链', () => {
  it('按逗号解析并保持顺序', () => {
    const chain = providerChain('tencent,eastmoney-kline,eastmoney-fund,sina')
    expect(chain.map((p) => p.label)).toEqual(['TENCENT', 'EASTMONEY-KLINE', 'EASTMONEY-FUND', 'SINA'])
  })

  it('空值、未知项和重复项明确报错，绝不回落模拟源', () => {
    expect(() => providerChain('nonsense')).toThrow('未知行情源')
    expect(() => providerChain('')).toThrow('不能为空')
    expect(() => providerChain('tencent,unknown')).toThrow('未知行情源')
    expect(() => providerChain('tencent,tencent')).toThrow('重复行情源')
    expect(providerChain('tencent,eastmoney-fund').map((p) => p.label)).toEqual(['TENCENT', 'EASTMONEY-FUND'])
  })

  it('按市场与能力分流，场内 ETF 不会进入场外基金净值源', () => {
    const spec = 'tencent,sge-daily,eastmoney-kline,eastmoney-fund,sina'
    expect(providerLabelsFor('515880', 'HISTORY', 'EXCHANGE', spec)).toEqual(['TENCENT', 'EASTMONEY-KLINE', 'SINA'])
    expect(providerLabelsFor('USQQQM', 'HISTORY', 'EXCHANGE', spec)).toEqual(['TENCENT'])
    expect(providerLabelsFor('005094', 'HISTORY', 'FUND', spec)).toEqual(['EASTMONEY-FUND'])
    expect(providerLabelsFor('515880', 'QUOTE', 'EXCHANGE', spec)).toEqual(['TENCENT', 'SINA'])
    expect(providerLabelsFor('161128', 'QUOTE', 'EXCHANGE', spec)).toEqual(['TENCENT', 'SINA'])
    expect(providerLabelsFor('161128', 'HISTORY', 'EXCHANGE', spec)).toEqual(['TENCENT', 'EASTMONEY-KLINE', 'SINA'])
    expect(providerLabelsFor('161128', 'QUOTE', 'FUND', spec)).toEqual(['EASTMONEY-FUND'])
    expect(providerLabelsFor('sh000300', 'HISTORY', 'AUTO', spec)).toEqual(['TENCENT', 'EASTMONEY-KLINE', 'SINA'])
    expect(providerLabelsFor('AU9999', 'QUOTE', 'AUTO', spec)).toEqual(['EASTMONEY-KLINE', 'SINA'])
    expect(providerLabelsFor('AU9999', 'HISTORY', 'AUTO', spec)).toEqual(['SGE-DAILY', 'EASTMONEY-KLINE'])
    expect(providerLabelsFor('AU9999', 'QUOTE', 'AUTO', spec)).not.toContain('SIMULATED')
  })

  it('显式场内路由真正传入报价适配器并保留原资产代码', async () => {
    const previous = process.env.MARKET_PROVIDER
    process.env.MARKET_PROVIDER = 'tencent'
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(
      'v_sz161128="51~标普信息科技LOF~161128~7.346~7.423~~~~~~~~~~~~~~~~~~~~~~~~~~20260928161451"',
    ))
    try {
      const quote = await quoteSmart('161128', { route: 'EXCHANGE' })
      expect(fetchMock).toHaveBeenCalledWith('https://qt.gtimg.cn/q=sz161128', expect.any(Object))
      expect(quote.symbol).toBe('161128')
      expect(quote.price).toBe(7.346)
      expect(quote.kind).toBe('MARKET')
    } finally {
      fetchMock.mockRestore()
      if (previous === undefined) delete process.env.MARKET_PROVIDER
      else process.env.MARKET_PROVIDER = previous
    }
  })

  it('显式场内路由真正传入日线适配器', async () => {
    const previous = process.env.MARKET_PROVIDER
    process.env.MARKET_PROVIDER = 'eastmoney-kline'
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      data: { klines: ['2026-09-28,7.400,7.346,7.467,7.342,140593'] },
    })))
    try {
      const result = await historySmart('161128', new Date('2026-09-28'), new Date('2026-09-29'), { route: 'EXCHANGE' })
      expect(fetchMock.mock.calls[0][0]).toContain('secid=0.161128')
      expect(result).toMatchObject({ status: 'OK', source: 'EASTMONEY-KLINE' })
      expect(result.bars[0].close).toBe(7.346)
    } finally {
      fetchMock.mockRestore()
      if (previous === undefined) delete process.env.MARKET_PROVIDER
      else process.env.MARKET_PROVIDER = previous
    }
  })

  it('显式模拟环境仍可覆盖所有市场能力', () => {
    expect(providerLabelsFor('515880', 'HISTORY', 'EXCHANGE', 'simulated')).toEqual(['SIMULATED'])
    expect(providerLabelsFor('005094', 'HISTORY', 'FUND', 'simulated')).toEqual(['SIMULATED'])
  })
})

describe('模拟数据底线：生产环境宁可缺省，绝不伪造', () => {
  const saved = process.env.MARKET_PROVIDER
  afterEach(() => {
    if (saved === undefined) delete process.env.MARKET_PROVIDER
    else process.env.MARKET_PROVIDER = saved
  })

  it('未配置 MARKET_PROVIDER 时默认真实链，不含模拟源', () => {
    delete process.env.MARKET_PROVIDER
    expect(providerChain().map((p) => p.label)).toEqual(['TENCENT', 'SGE-DAILY', 'EASTMONEY-KLINE', 'EASTMONEY-FUND', 'SINA'])
    expect(simulatedAllowed()).toBe(false)
  })

  it('只有显式写入 simulated 才允许模拟回落', () => {
    process.env.MARKET_PROVIDER = 'tencent,eastmoney-fund,sina'
    expect(simulatedAllowed()).toBe(false)
    process.env.MARKET_PROVIDER = 'tencent,simulated'
    expect(simulatedAllowed()).toBe(true)
  })

  it('真实链下黄金报价失败时不回落模拟价', async () => {
    process.env.MARKET_PROVIDER = 'tencent'
    await expect(quoteSmart('AU9999')).rejects.toThrow('全部行情源均不可用')
    const { bars, source } = await historySmart('AU9999', new Date('2026-01-01'), new Date('2026-02-01'))
    expect(bars).toEqual([])
    expect(source).toBe('NONE')
  })

  it('东财黄金报价失败后可用新浪 Au99.99，仍不使用模拟源', async () => {
    process.env.MARKET_PROVIDER = 'eastmoney-kline,sina'
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.includes('eastmoney.com')) return new Response('nope', { status: 502 })
      if (url.includes('hq.sinajs.cn')) {
        return new Response('var hq_str_gds_AU9999="779.99,0,779.99,783.97,786.00,773.00,22:57:29,784.93,782.50,6914,94.00,1.00,2026-11-30,沪金99";')
      }
      throw new Error(`unexpected ${url}`)
    })
    try {
      const quote = await quoteSmart('AU9999')
      expect(quote.source).toBe('SINA')
      expect(quote.kind).toBe('MARKET')
      expect(quote.price).toBe(779.99)
      expect(quote.prevClose).toBe(784.93)
      expect(quote.source).not.toBe('SIMULATED')
    } finally {
      fetchMock.mockRestore()
    }
  })

  it('黄金行情源全部失败时明确失败，不编造价格', async () => {
    process.env.MARKET_PROVIDER = 'sge-daily,eastmoney-kline,sina'
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('down', { status: 503 }))
    try {
      await expect(quoteSmart('AU999')).rejects.toThrow('全部行情源均不可用')
      const history = await historySmart('AU9999', new Date('2026-11-01'), new Date('2026-11-30'))
      expect(history.status).toBe('FAILED')
      expect(history.source).toBe('NONE')
      expect(history.bars).toEqual([])
    } finally {
      fetchMock.mockRestore()
    }
  })

  it('上金所官方日线可用时不访问东财，官方请求失败时使用东财', async () => {
    vi.stubEnv('MARKET_PROVIDER', 'sge-daily,eastmoney-kline,sina')
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(`
        <table><tr><th>收盘价</th></tr><tr>
        <!-- <td>1</td> --><td>2026-12-03</td><td>Au99.99</td>
        <td>779.00</td><td>791.00</td><td>776.02</td><td>786.00</td>
        </tr></table><script>var totalPage=1;</script>
      `))
      .mockResolvedValueOnce(new Response('unavailable', { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: { klines: ['2026-12-03,779,786,791,776.02,3838.64'] } })))
    try {
      const day = new Date('2026-12-03T00:00:00Z')
      const official = await historySmart('AU999', day, day, { route: 'EXCHANGE' })
      expect(official).toMatchObject({ source: 'SGE-DAILY', status: 'OK', bars: [{ date: day, close: 786 }] })
      expect(fetchMock).toHaveBeenCalledTimes(1)

      const fallback = await historySmart('AU9999', day, day, { route: 'EXCHANGE' })
      expect(fallback).toMatchObject({ source: 'EASTMONEY-KLINE', status: 'OK', bars: [{ date: day, close: 786 }] })
      expect(fallback.errors).toEqual([{ provider: 'SGE-DAILY', message: '上金所每日行情响应异常 503' }])
    } finally {
      fetchMock.mockRestore()
      vi.unstubAllEnvs()
    }
  })

  it('显式模拟模式下非标代码才回落模拟价', async () => {
    process.env.MARKET_PROVIDER = 'simulated'
    const quote = await quoteSmart('AU9999')
    expect(quote.source).toBe('SIMULATED')
  })
})

describe('资产名称解析（自动识别）', () => {
  it('东财基金名解析', () => {
    expect(parseFundName('var fS_name = "易方达消费行业股票";var x=1;')).toBe('易方达消费行业股票')
    expect(parseFundName('var other = 1;')).toBeNull()
  })

  it('腾讯报文名称解析', () => {
    expect(parseTencentName('1~贵州茅台~600519~1297.41~1292.01')).toBe('贵州茅台')
    expect(parseTencentName('100~TENCENT~00700~434.6')).toBe('TENCENT')
    expect(parseTencentName('')).toBeNull()
    expect(parseTencentName('1~~600519~1297.41')).toBeNull()
  })
})
