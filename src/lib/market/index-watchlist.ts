export const INDEX_MARKETS = [
  {
    key: 'cn',
    label: 'A 股',
    timezone: 'Asia/Shanghai',
    indices: [
      { symbol: 'sh000001', label: '上证指数' },
      { symbol: 'sh000300', label: '沪深300' },
      { symbol: 'sz399006', label: '创业板指' },
      { symbol: 'sh000688', label: '科创50' },
    ],
  },
  {
    key: 'us',
    label: '美股',
    timezone: 'America/New_York',
    indices: [
      { symbol: '^GSPC', label: '标普500' },
      { symbol: '^NDX', label: '纳斯达克100' },
      { symbol: '^SOX', label: '费城半导体' },
    ],
  },
] as const

export type IndexMarket = typeof INDEX_MARKETS[number]
