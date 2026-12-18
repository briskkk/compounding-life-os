import { describe, expect, it } from 'vitest'
import { parseQuotePayload, parseUsFullCode } from '@/lib/market/tencent'

describe('腾讯美股交易所后缀解析', () => {
  it('识别 AMEX / NASDAQ / NYSE 后缀', () => {
    expect(parseUsFullCode('200~领航信息科技ETF~VGT.AM~113.30~114.39')).toBe('usVGT.AM')
    expect(parseUsFullCode('200~苹果~AAPL.OQ~333.02~321.66')).toBe('usAAPL.OQ')
    expect(parseUsFullCode('200~摩根大通~JPM.N~200.1~199.9')).toBe('usJPM.N')
  })

  it('无后缀或异常报文返回 null（回落默认 .OQ）', () => {
    expect(parseUsFullCode('200~苹果~AAPL~333.02')).toBeNull()
    expect(parseUsFullCode('')).toBeNull()
    expect(parseUsFullCode('v_pv_none_match="1"')).toBeNull()
  })
})

describe('腾讯批量报价停牌识别', () => {
  it('A 股/场内 ETF 今开与成交量均为 0 时标为 suspended，正常成交与指数不标', () => {
    const raw = [
      'v_sz159632="51~纳斯达克ETF华安~159632~2.333~2.333~0.000~0~0~0~0.000~~~~~~~~~~~~~~~~~~~~~20261218094212~0.000~0.00";',
      'v_sz159501="51~纳指ETF嘉实~159501~2.010~1.981~2.005~12345~0~0~0.000~~~~~~~~~~~~~~~~~~~~~20261218103100~0.029~1.46";',
      'v_sh000300="1~沪深300~000300~4000.00~3990.00~0.000~0~0~0~0.000~~~~~~~~~~~~~~~~~~~~~20261218093000~10.00~0.25";',
    ].join('\n')
    const parsed = parseQuotePayload(raw)
    expect(parsed.get('sz159632')?.suspended).toBe(true)
    expect(parsed.get('sz159501')?.suspended).toBeUndefined()
    expect(parsed.get('sh000300')?.suspended).toBeUndefined()
  })
})
