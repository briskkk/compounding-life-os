import { describe, expect, it } from 'vitest'
import {
  DEFAULT_QDII_CONFIG,
  buildQdiiIndexSummaries,
  classifyPremiumZone,
  computeHistoricalPremiumSeries,
  computeOverseasExposure,
  computeQdiiEtfRows,
  detectQdiiSwitchOpportunities,
  normalizeQdiiConfig,
  shouldApplyFuturesToIopv,
  simulateQdiiDeployment,
  type QdiiHoldingInput,
  type QdiiPremiumRawSnapshot,
  type UsFuturesQuote,
} from '@/lib/engine/qdii-premium'
import { parseSinaUsFuturesBatch, parseTencentQdiiBatch } from '@/lib/market/qdii-premium-data'

function makeFutures(overrides?: Partial<UsFuturesQuote>): UsFuturesQuote {
  return {
    symbol: 'NQ',
    label: '纳斯达克100期货 (NQ)',
    price: 28317.5,
    prevSettle: 28118.25,
    changePct: 28317.5 / 28118.25 - 1,
    tradingDate: '2026-12-21',
    spotTradingDate: '2026-12-18',
    updatedAt: '2026-12-21T08:11:55.000Z',
    source: 'SINA',
    ...overrides,
  }
}

describe('QDII 溢价数据解析器', () => {
  it('解析腾讯 ETF 批量报文（现价 / IOPV / 溢价率 / 成交额 / 规模 / 净值 / 停牌）', () => {
    const sample = [
      'v_sh513100="1~纳指ETF国泰~513100~2.216~2.145~2.194~2298225~1407602~890623~2.216~191~2.215~3524~2.214~3280~2.213~6708~2.212~3255~2.217~13140~2.218~5820~2.219~2389~2.220~7608~2.221~276~~20261221161142~0.071~3.31~2.218~2.181~2.216/2298225/505634548~2298225~50563~2.37~~~2.218~2.181~1.72~214.61~214.61~0.00~2.360~1.931~2.80~-12275~2.200~~~~~~50563.4548~87.8422~3964~   A~ETF~16.39~5.93~~~~2.577~1.664~4.73~8.10~-2.34~9684610600~9684610600~-26.57~29.74~9684610600~19.26~1.8581~15.66~0.00~1.8307~CNY~0~___D__F__Y~2.211~3469~";',
      'v_sz159612="51~标普500ETF国泰~159612~1.994~1.960~0.000~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~~20261221100000~0.034~1.73~0~0~0/0/0~0~0~0~~~0~0~0~10.19~10.19~0~0~0~0~0~0~~~~~~0~0~0~A~ETF~0~0~~~~0~0~0~0~0~0~0~0~0~9.80~1.8161~0~0~1.7914~CNY~0~~0~0~";',
    ].join('\n')

    const parsed = parseTencentQdiiBatch(sample)
    const q513100 = parsed.get('513100')!
    expect(q513100.name).toBe('纳指ETF国泰')
    expect(q513100.price).toBeCloseTo(2.216, 4)
    expect(q513100.iopv).toBeCloseTo(1.8581, 4)
    expect(q513100.reportedPremiumRate).toBeCloseTo(0.1926, 4)
    expect(q513100.latestNav).toBeCloseTo(1.8307, 4)
    expect(q513100.turnoverWan).toBe(50563)
    expect(q513100.marketCapYi).toBeCloseTo(214.61, 2)
    expect(q513100.tradingDate).toBe('2026-12-21')
    expect(q513100.suspended).toBe(false)

    const q159612 = parsed.get('159612')!
    expect(q159612.suspended).toBe(true)
    expect(q159612.iopv).toBeCloseTo(1.8161, 4)
  })

  it('解析新浪美股期指与现货收盘日报文', () => {
    const sample = [
      'var hq_str_hf_NQ="28317.510,,28316.250,28317.500,28326.250,27988.750,16:11:55,28118.250,28126.000,0,2,1,2026-12-21,纳斯达克指数期货,0";',
      'var hq_str_hf_ES="7399.510,,7399.000,7399.250,7402.500,7354.500,16:11:55,7372.000,7380.000,0,8,29,2026-12-21,标普500指数期货,0";',
      'var hq_str_gb_ndx="纳斯达克100,27826.76,1.53,2026-12-19 09:16:51,420.46,27336.36,27838.78,27245.52,31361.36,22841.41,0,0,0,0,--,0,0,0,0,0,0,0,0,0,,Dec 18 05:15PM EST,27406.29,0,1,2026,0,0,0,0,0,,";',
      'var hq_str_gb_inx="标普500指数,7301.33,1.46,2026-12-19 05:40:47,104.73,7199.25,7317.12,7181.06,7844.52,6316.91,0,0,0,0,--,0,0,0,0,0,0,0,0,0,,Dec 18 04:40PM EST,7196.60,0,1,2026,0,0,0,0,0,,";',
    ].join('\n')

    const parsed = parseSinaUsFuturesBatch(sample)
    expect(parsed.nq.source).toBe('SINA')
    expect(parsed.nq.tradingDate).toBe('2026-12-21')
    expect(parsed.nq.spotTradingDate).toBe('2026-12-18')
    expect(parsed.nq.changePct).toBeCloseTo(28317.51 / 28118.25 - 1, 5)
    expect(parsed.es.spotTradingDate).toBe('2026-12-18')
    expect(parsed.es.changePct).toBeCloseTo(7399.51 / 7372 - 1, 5)
  })
})

describe('QDII 双口径溢价计算、换仓提示与建仓试算', () => {
  it('防重复计入：仅当期货交易日晚于美股现货收盘日才叠加期指变动', () => {
    expect(shouldApplyFuturesToIopv(makeFutures({ tradingDate: '2026-12-21', spotTradingDate: '2026-12-18' }), '2026-12-21')).toBe(true)
    expect(shouldApplyFuturesToIopv(makeFutures({ tradingDate: '2026-12-18', spotTradingDate: '2026-12-18' }), '2026-12-21')).toBe(false)
    expect(shouldApplyFuturesToIopv(makeFutures({ source: 'UNAVAILABLE', changePct: null }), '2026-12-21')).toBe(false)
  })

  it('识别同指数最优高流动性标的与已持仓高切低换仓价差', () => {
    const raw: QdiiPremiumRawSnapshot = {
      fetchedAt: '2026-12-21T08:00:00.000Z',
      simulated: false,
      futures: {
        nq: makeFutures({ changePct: 0.01 }),
        es: makeFutures({ symbol: 'ES', label: '标普500期货 (ES)', changePct: 0.005 }),
      },
      etfs: [
        {
          symbol: '513100',
          name: '纳指ETF国泰',
          indexGroup: 'NDX',
          isDefault: true,
          price: 2.2,
          prevClose: 2.15,
          changePct: 0.023,
          iopv: 1.85,
          reportedPremiumRate: 2.2 / 1.85 - 1,
          latestNav: 1.83,
          latestNavDate: '2026-12-17',
          turnoverWan: 50_000,
          marketCapYi: 210,
          tradingDate: '2026-12-21',
          exchangeTime: '2026-12-21 15:00:00',
          suspended: false,
          source: 'TENCENT',
        },
        {
          symbol: '513110',
          name: '纳指ETF华泰柏瑞',
          indexGroup: 'NDX',
          isDefault: true,
          price: 2.44,
          prevClose: 2.4,
          changePct: 0.016,
          iopv: 2.13,
          reportedPremiumRate: 2.44 / 2.13 - 1,
          latestNav: 2.1,
          latestNavDate: '2026-12-17',
          turnoverWan: 28_000,
          marketCapYi: 56,
          tradingDate: '2026-12-21',
          exchangeTime: '2026-12-21 15:00:00',
          suspended: false,
          source: 'TENCENT',
        },
        {
          symbol: '513870',
          name: '低流动小盘纳指',
          indexGroup: 'NDX',
          isDefault: true,
          price: 1.9,
          prevClose: 1.88,
          changePct: 0.01,
          iopv: 1.8,
          reportedPremiumRate: 1.9 / 1.8 - 1,
          latestNav: 1.78,
          latestNavDate: '2026-12-17',
          turnoverWan: 500, // 低于默认 5000 万门槛
          marketCapYi: 3,
          tradingDate: '2026-12-21',
          exchangeTime: '2026-12-21 15:00:00',
          suspended: false,
          source: 'TENCENT',
        },
      ],
    }

    const holdings: QdiiHoldingInput[] = [
      { assetId: 'a1', symbol: '513100', name: '纳指ETF国泰', cls: 'ETF', currency: 'CNY', valueCny: 100_000, quantity: 45_000 },
      { assetId: 'a2', symbol: 'CASH-CNY', name: '活期现金', cls: 'CASH', currency: 'CNY', valueCny: 300_000, quantity: 300_000 },
    ]

    const rows = computeQdiiEtfRows(raw, holdings, DEFAULT_QDII_CONFIG)
    const summaries = buildQdiiIndexSummaries(rows, raw, DEFAULT_QDII_CONFIG, 25)
    const ndx = summaries.find((s) => s.group === 'NDX')!

    // 低流动性 513870 虽然溢价更低，但最优高流动应为 513110
    expect(ndx.bestLiquid?.symbol).toBe('513110')
    expect(ndx.futuresApplied).toBe(true)

    const r513100 = rows.find((r) => r.symbol === '513100')!
    expect(r513100.futuresApplied).toBe(true)
    expect(r513100.realtimePremiumRate!).toBeLessThan(r513100.iopvPremiumRate!)
    expect(r513100.held).toBe(true)

    // 换仓机会：513100 比 513110 贵超过 2%
    const swaps = detectQdiiSwitchOpportunities(rows, summaries, DEFAULT_QDII_CONFIG)
    expect(swaps).toHaveLength(1)
    expect(swaps[0].heldSymbol).toBe('513100')
    expect(swaps[0].targetSymbol).toBe('513110')
    expect(swaps[0].spreadRate).toBeGreaterThan(0.03)
    expect(swaps[0].estimatedSpreadGainCny).toBeGreaterThan(3000)

    // 仓位缺口与场内 vs 场外试算
    const exposure = computeOverseasExposure(holdings, DEFAULT_QDII_CONFIG)
    expect(exposure.investableTotalCny).toBe(400_000)
    expect(exposure.currentOverseasPct).toBeCloseTo(25, 2)
    expect(exposure.gapCny).toBe(100_000)

    const comp = simulateQdiiDeployment(100_000, 'NDX', summaries, DEFAULT_QDII_CONFIG)
    expect(comp.offExchangeDailyLimitCny).toBe(1000)
    expect(comp.offExchangeTradingDays).toBe(100)
    expect(comp.onExchangeIntrinsicValueCny).toBeGreaterThan(80_000)
    expect(comp.onExchangeIntrinsicValueCny! + comp.onExchangePremiumCostCny!).toBe(100_000)
  })

  it('历史溢价率严格按美股 T-1 净值对齐、剔除拆分异常点并叠加买卖打点', () => {
    const navs = [
      { date: '2026-01-05', nav: 1.0 },
      { date: '2026-01-06', nav: 1.05 },
      { date: '2026-01-07', nav: 1.02 },
      { date: '2026-01-08', nav: 1.04 },
    ]
    const bars = [
      { date: '2026-01-06', close: 1.05 }, // 必须除以 01-05 净值 1.0 (+5%)，不能用 01-06 净值 1.05 (0%)
      { date: '2026-01-07', close: 1.155 }, // 除以 01-06 净值 1.05 (+10%)
      { date: '2026-01-08', close: 3.5 }, // >80% 异常点，应剔除
      { date: '2026-01-09', close: 1.092 }, // 除以 01-08 净值 1.04 (+5%)
    ]
    const res = computeHistoricalPremiumSeries('513100', bars, navs, {
      isUsCrossTimezone: true,
      currentPremiumRate: 0.1,
      trades: [{ date: '2026-01-07', type: 'BUY', amountCny: 20_000 }],
    })
    expect(res.points).toHaveLength(3)
    expect(res.points[0].refNavDate).toBe('2026-01-05')
    expect(res.points[0].premiumRate).toBeCloseTo(0.05, 4)
    expect(res.points[1].premiumRate).toBeCloseTo(0.1, 4)
    expect(res.points[1].buyAmountCny).toBe(20_000)
    expect(res.stats.medianRate).toBeCloseTo(0.05, 4)
    expect(res.stats.currentPercentile).toBe(1)
  })

  it('纪律分级与配置规范化边界防护', () => {
    expect(classifyPremiumZone(-0.005, false).zone).toBe('DISCOUNT')
    expect(classifyPremiumZone(0.01, false).zone).toBe('FAIR')
    expect(classifyPremiumZone(0.03, false).zone).toBe('CAUTION')
    expect(classifyPremiumZone(0.05, false).zone).toBe('HIGH')
    expect(classifyPremiumZone(0.08, false).zone).toBe('DANGER')
    expect(classifyPremiumZone(0.01, true).zone).toBe('SUSPENDED')

    const norm = normalizeQdiiConfig({
      buyMaxPct: -5,
      cautionMaxPct: 0.1,
      customWatchlist: [
        { symbol: '513100', group: 'NDX' }, // 默认池已存在，应去重
        { symbol: 'invalid', group: 'CUSTOM' },
        { symbol: '513520', group: 'CUSTOM' },
        { symbol: '513520', group: 'CUSTOM' },
      ],
      offExchangeQuotas: [
        { id: 'a', name: '广发纳指C', indexGroup: 'NDX', dailyLimitCny: 500, enabled: true },
        { id: 'b', name: '   ', indexGroup: 'SP500', dailyLimitCny: 1000, enabled: true },
      ],
    })
    expect(norm.buyMaxPct).toBe(0)
    expect(norm.cautionMaxPct).toBeGreaterThan(norm.buyMaxPct)
    expect(norm.customWatchlist).toEqual([{ symbol: '513520', group: 'CUSTOM' }])
    expect(norm.offExchangeQuotas).toHaveLength(1)
  })
})
