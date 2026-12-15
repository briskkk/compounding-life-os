import { describe, expect, it } from 'vitest'
import {
  buildBroadIndexRows,
  buildMarketExposureMatrix,
  buildSentimentHistoryWithTrades,
  classifyHoldingMarketBucket,
  computePortfolioThermometer,
  DEFAULT_DISCIPLINE_RULES,
  evaluateMacroEnvironment,
  evaluateVolatilityGauge,
  normalizeDisciplineRules,
  resolveThermometerNativePrice,
  simulateCashDeployment,
} from '@/lib/engine/market-thermometer'
import {
  parseCboeDailyCsv,
  parseCnnFearGreed,
  parseDanjuanValuations,
  parseEastmoneyMacroQuote,
  parseEastmoneyUs10yHistory,
  parseSinaDxyQuote,
  parseSinaForexDailyKLine,
  parseYahooDailySnapshot,
  type GlobalMarketThermometerRaw,
  type MarketDailySnapshot,
} from '@/lib/market/thermometer-data'

function makePoints(start: number, step: number, count = 40) {
  return Array.from({ length: count }, (_, i) => ({
    date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
    close: Math.max(1, start + i * step),
  }))
}

function makeSnap(symbol: string, label: string, latest: number | null, points = makePoints(100, 0.5)): MarketDailySnapshot {
  return {
    symbol,
    label,
    latest,
    prevClose: latest != null ? latest * 0.98 : null,
    changePct: latest != null ? 0.02 : null,
    asOf: '2026-12-09T00:00:00.000Z',
    points,
    source: 'TEST',
  }
}

describe('持仓市场温度计引擎', () => {
  it('按持仓市值加权计算组合温度并准确划分冷热区间', () => {
    const hotSeries = makePoints(100, 1, 40)
    const coldSeries = makePoints(140, -1, 40)

    const res = computePortfolioThermometer(
      [
        { assetId: 'hot', name: '热门ETF', symbol: 'HOT', cls: 'ETF', valueCny: 80_000, currentPrice: 140 },
        { assetId: 'cold', name: '冷门基金', symbol: 'COLD', cls: 'FUND', valueCny: 20_000, currentPrice: 100 },
        { assetId: 'cash', name: '现金', symbol: 'CASH-CNY', cls: 'CASH', valueCny: 50_000, currentPrice: 1 },
      ],
      new Map([
        ['HOT', hotSeries],
        ['COLD', coldSeries],
      ]),
    )

    expect(res.items).toHaveLength(2)
    expect(res.coverageWeight).toBe(1)
    expect(res.items[0].zone).toBe('OVERHEATED')
    expect(res.items[1].zone).toBe('FREEZING')
    expect(res.weightedTemperature!).toBeGreaterThan(65)
  })

  it('历史收盘价不足 20 天时不伪造温度并计入缺失统计', () => {
    const res = computePortfolioThermometer(
      [{ assetId: 'new', name: '新基金', symbol: 'NEW', cls: 'FUND', valueCny: 10_000, currentPrice: 1.05 }],
      new Map([['NEW', [{ date: '2026-12-01', close: 1.0 }]]]),
    )
    expect(res.weightedTemperature).toBeNull()
    expect(res.missingCount).toBe(1)
  })

  it('外币持仓使用原币种现价与历史收盘价对齐，不因人民币折算产生虚假过热或偏冷', () => {
    // 美元 ETF 历史收盘价在 $180–$220 之间，当前回落至 $190（低于均线）
    const usdRate = 7.2
    const hkdRate = 0.92
    const usdSeries = makePoints(180, 1, 40) // 180..219, MA ≈ 199.5
    const hkdSeries = makePoints(300, 1, 40) // 300..339, MA ≈ 319.5

    const usdNativePrice = resolveThermometerNativePrice({
      quotePrice: 190,
      valuedPriceCny: 190 * usdRate,
      priceSource: 'MARKET',
      currencyRate: usdRate,
    })
    const hkdFallbackNativePrice = resolveThermometerNativePrice({
      quotePrice: null,
      valuedPriceCny: 330 * hkdRate,
      priceSource: 'MARKET',
      currencyRate: hkdRate,
    })
    const costOnlyPrice = resolveThermometerNativePrice({
      quotePrice: null,
      valuedPriceCny: 1500,
      priceSource: 'COST',
      currencyRate: usdRate,
    })

    expect(usdNativePrice).toBe(190)
    expect(hkdFallbackNativePrice).toBeCloseTo(330, 6)
    expect(costOnlyPrice).toBeNull()

    const res = computePortfolioThermometer(
      [
        {
          assetId: 'qqqm',
          name: '纳指100ETF·QQQM',
          symbol: 'USQQQM',
          cls: 'ETF',
          currency: 'USD',
          valueCny: 50_000,
          currentPrice: usdNativePrice,
        },
        {
          assetId: 'hk',
          name: '恒生科技ETF',
          symbol: '03033.HK',
          cls: 'ETF',
          currency: 'HKD',
          valueCny: 50_000,
          currentPrice: hkdFallbackNativePrice,
        },
      ],
      new Map([
        ['USQQQM', usdSeries],
        ['03033.HK', hkdSeries],
      ]),
    )

    const qqqm = res.items.find((i) => i.symbol === 'USQQQM')!
    const hk = res.items.find((i) => i.symbol === '03033.HK')!

    expect(qqqm.maDeviation!).toBeLessThan(0)
    expect(qqqm.percentile250).toBeLessThan(0.5)
    expect(qqqm.temperature).toBeLessThan(50)

    expect(hk.maDeviation!).toBeGreaterThan(0)
    expect(hk.percentile250).toBeGreaterThan(0.7)
    expect(hk.temperature).toBeGreaterThan(60)
  })

  it('黄金采用近 3 年窗口计算温度，避免将大涨后高位回调误判为冰点恐慌', () => {
    // 模拟 3 年走势：前 500 日从 440 稳步涨至 940，后 250 日冲高至 1240 再回调至 810
    const goldPoints: Array<{ date: string; close: number }> = []
    for (let i = 0; i < 750; i++) {
      const date = new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10)
      let close: number
      if (i < 500) {
        close = 440 + i
      } else if (i < 580) {
        close = 940 + ((i - 500) / 80) * 300 // 冲高至 1240
      } else {
        close = 1240 - ((i - 580) / 169) * 430 // 回调至 810
      }
      goldPoints.push({ date, close: Math.round(close * 100) / 100 })
    }
    const latest = 810

    const raw: GlobalMarketThermometerRaw = {
      fetchedAt: '2026-12-10T00:00:00.000Z',
      simulated: false,
      gauges: {
        vxn: makeSnap('^VXN', 'VXN', 22),
        vix: makeSnap('^VIX', 'VIX', 18),
        gvz: makeSnap('^GVZ', 'GVZ', 29.9),
        tnx: makeSnap('^TNX', 'TNX', null, []),
        dxy: makeSnap('DX-Y.NYB', 'DXY', null, []),
      },
      cnn: {
        score: 45,
        rating: 'neutral',
        previousClose: 45,
        previous1Week: 45,
        previous1Month: 45,
        previous1Year: 50,
        updatedAt: '2026-12-10T00:00:00.000Z',
        history: [],
        indicators: [],
        source: 'CNN',
      },
      indices: {
        AU9999: makeSnap('AU9999', '黄金 Au99.99', latest, goldPoints),
      },
      valuations: {},
      valuationSource: 'UNAVAILABLE',
    }

    const broad = buildBroadIndexRows(raw, [])
    const goldRow = broad.find((r) => r.symbol === 'AU9999')!
    expect(goldRow.trendWindowLabel).toBe('3年')
    // 3 年区间 [440, 1240]，当前 810 位于约 46% 位置，落在常温区而非冰点（<20°）
    expect(goldRow.temperature!).toBeGreaterThanOrEqual(35)
    expect(goldRow.temperature!).toBeLessThan(65)
    expect(goldRow.trafficLight).toBe('YELLOW')
    expect(goldRow.drawdownFrom1yHigh!).toBeCloseTo((810 - 1240) / 1240, 2)

    // 持仓单标的明细对黄金同样使用 3 年窗口，与上方卡片口径一致
    const portfolio = computePortfolioThermometer(
      [{ assetId: 'gold', name: '黄金 Au99.99', symbol: 'AU9999', cls: 'GOLD', currency: 'CNY', valueCny: 50_000, currentPrice: latest }],
      new Map([['AU9999', goldPoints]]),
    )
    expect(portfolio.items[0].temperature).toBe(goldRow.temperature)
    expect(portfolio.items[0].zone).toBe('NEUTRAL')
  })

  it('正确识别纳斯达克 VXN 极度恐慌并支持缺失数据优雅降级', () => {
    const vxnHigh = evaluateVolatilityGauge('vxn', makeSnap('^VXN', 'VXN', 37.5, makePoints(18, 0.4, 50)))
    expect(vxnHigh.level).toBe('EXTREME_FEAR')
    expect(vxnHigh.isExtremeFear).toBe(true)
    expect(vxnHigh.temperature!).toBeLessThan(20)
    expect(vxnHigh.percentile52w!).toBeGreaterThan(0.9)

    const vxnMissing = evaluateVolatilityGauge('vxn', makeSnap('^VXN', 'VXN', null, []))
    expect(vxnMissing.level).toBeNull()
    expect(vxnMissing.levelLabel).toBe('暂不可用')
    expect(vxnMissing.temperature).toBeNull()
  })

  it('自动将 QDII 纳指基金、黄金、港股与现金归入对应市场阵营', () => {
    expect(classifyHoldingMarketBucket({ name: '景顺长城纳斯达克科技ETF联接(QDII)A', symbol: '017091', cls: 'FUND', currency: 'CNY' })).toBe('US_TECH')
    expect(classifyHoldingMarketBucket({ name: '黄金 Au99.99', symbol: 'AU9999', cls: 'GOLD', currency: 'CNY' })).toBe('GOLD')
    expect(classifyHoldingMarketBucket({ name: '恒生科技ETF', symbol: '513180', cls: 'ETF', currency: 'CNY' })).toBe('HK_EQUITY')
    expect(classifyHoldingMarketBucket({ name: '人民币现金', symbol: 'CASH-CNY', cls: 'CASH', currency: 'CNY' })).toBe('CASH')
    expect(classifyHoldingMarketBucket({ name: '沪深300ETF', symbol: '510300', cls: 'ETF', currency: 'CNY' })).toBe('CN_EQUITY')
  })

  it('现金弹药试算器优先向极度恐慌市场倾斜，过热市场分配为 0', () => {
    const raw: GlobalMarketThermometerRaw = {
      fetchedAt: '2026-12-09T00:00:00.000Z',
      simulated: false,
      gauges: {
        vxn: makeSnap('^VXN', 'VXN', 38, makePoints(20, 0.3, 50)),
        vix: makeSnap('^VIX', 'VIX', 31, makePoints(16, 0.3, 50)),
        gvz: makeSnap('^GVZ', 'GVZ', 16, makePoints(15, 0.05, 50)),
        tnx: makeSnap('^TNX', 'TNX', 4.2),
        dxy: makeSnap('DX-Y.NYB', 'DXY', 103),
      },
      cnn: {
        score: 18,
        rating: 'extreme fear',
        previousClose: 22,
        previous1Week: 30,
        previous1Month: 45,
        previous1Year: 60,
        updatedAt: '2026-12-09T00:00:00.000Z',
        history: [],
        indicators: [],
        source: 'CNN',
      },
      indices: {
        '^NDX': makeSnap('^NDX', '纳斯达克100', 17_000, makePoints(21_000, -100, 40)),
        '^GSPC': makeSnap('^GSPC', '标普500', 5400, makePoints(6000, -15, 40)),
        sh000300: makeSnap('sh000300', '沪深300', 3800, makePoints(3700, 2, 40)),
        sh000905: makeSnap('sh000905', '中证500', 5400, makePoints(5300, 2, 40)),
        sz399006: makeSnap('sz399006', '创业板指', 2100, makePoints(2050, 1, 40)),
        sh000688: makeSnap('sh000688', '科创50', 950, makePoints(920, 1, 40)),
        '^HSI': makeSnap('^HSI', '恒生指数', 19_000, makePoints(19_500, -12, 40)),
        '^HSTECH': makeSnap('^HSTECH', '恒生科技', 4200, makePoints(4300, -3, 40)),
        AU9999: makeSnap('AU9999', '黄金 Au99.99', 680, makePoints(520, 4, 40)),
      },
      valuations: {
        sh000300: { code: 'SH000300', name: '沪深300', pe: 12, pePercentile: 0.3, pb: 1.3, pbPercentile: 0.25, dividendYield: 0.03, roe: 0.1, evaType: 'low', updatedAt: null },
      },
      valuationSource: 'DANJUAN',
    }

    const holdings = [
      { assetId: 'nasdaq', name: '纳斯达克100联接', symbol: '017091', cls: 'FUND', currency: 'CNY', valueCny: 50_000, costCny: 55_000, unrealizedCny: -5000, unrealizedPct: -0.09, currentPrice: 1.5 },
      { assetId: 'gold', name: '黄金 Au99.99', symbol: 'AU9999', cls: 'GOLD', currency: 'CNY', valueCny: 80_000, costCny: 60_000, unrealizedCny: 20_000, unrealizedPct: 0.33, currentPrice: 680 },
      { assetId: 'cash', name: '人民币现金', symbol: 'CASH-CNY', cls: 'CASH', currency: 'CNY', valueCny: 200_000, costCny: 200_000, unrealizedCny: 0, unrealizedPct: 0, currentPrice: 1 },
    ]

    const broad = buildBroadIndexRows(raw, holdings)
    const vxn = evaluateVolatilityGauge('vxn', raw.gauges.vxn)
    const vix = evaluateVolatilityGauge('vix', raw.gauges.vix)
    const gvz = evaluateVolatilityGauge('gvz', raw.gauges.gvz)
    const matrix = buildMarketExposureMatrix(holdings, broad, { vxn, vix, gvz }, raw.cnn.score)

    expect(matrix.cashTotalCny).toBe(200_000)
    const usRow = matrix.rows.find((r) => r.bucket === 'US_TECH')!
    expect(usRow.isExtremeFear).toBe(true)

    const plan = simulateCashDeployment(100_000, matrix.rows, DEFAULT_DISCIPLINE_RULES)
    const usAlloc = plan.items.find((i) => i.bucket === 'US_TECH')!
    const goldAlloc = plan.items.find((i) => i.bucket === 'GOLD')!

    expect(plan.allocatedCny).toBe(100_000)
    expect(usAlloc.amountCny).toBeGreaterThan(35_000)
    expect(goldAlloc.amountCny).toBe(0)
  })

  it('规范化自定义纪律规则并正确叠加历史情绪与买卖打点', () => {
    const normalized = normalizeDisciplineRules({
      extremeFearMax: 15,
      fearMax: 30,
      dcaMultipliers: [2.5, 1.5, 1, 0.2, 0],
    })
    expect(normalized.extremeFearMax).toBe(15)
    expect(normalized.dcaMultipliers[0]).toBe(2.5)

    const merged = buildSentimentHistoryWithTrades(
      [
        { date: '2026-10-01', score: 22 },
        { date: '2026-10-02', score: 25 },
      ],
      [
        { date: '2026-10-01', close: 36.2 },
        { date: '2026-10-02', close: 33.1 },
      ],
      [],
      [{ date: '2026-10-01', type: 'BUY', amountCny: 12_000, assetName: '纳斯达克100' }],
    )
    expect(merged).toHaveLength(2)
    expect(merged[0].buyAmountCny).toBe(12_000)
    expect(merged[0].tradeSummary).toContain('纳斯达克100')
  })

  it('正确解析 Yahoo / CNN / 蛋卷外部接口载荷', () => {
    const yahoo = parseYahooDailySnapshot(
      {
        chart: {
          result: [{
            meta: { regularMarketPrice: 35.5, previousClose: 32.0, regularMarketTime: 1_760_000_000 },
            timestamp: [1_759_800_000, 1_759_900_000],
            indicators: { quote: [{ close: [30.1, 32.0] }] },
          }],
        },
      },
      '^VXN',
      'VXN',
    )
    expect(yahoo.latest).toBe(35.5)
    expect(yahoo.points).toHaveLength(2)

    const cnn = parseCnnFearGreed({
      fear_and_greed: { score: 23.4, rating: 'extreme fear', previous_1_week: 35 },
      fear_and_greed_historical: { data: [{ x: 1_760_000_000_000, y: 23.4 }] },
      market_volatility_vix: { score: 18.2, rating: 'extreme fear', data: [{ y: 29.1 }] },
    })
    expect(cnn.score).toBe(23.4)
    expect(cnn.source).toBe('CNN')
    expect(cnn.history).toHaveLength(1)

    const dj = parseDanjuanValuations({
      data: {
        items: [{ index_code: 'SH000300', name: '沪深300', pe: 12.1, pe_percentile: 0.35, pb: 1.3, pb_percentile: 0.25, eva_type: 'low' }],
      },
    })
    expect(dj.sh000300?.pe).toBe(12.1)
    expect(dj.sh000300?.evaType).toBe('low')
  })

  it('正确解析 CBOE 官方 VXN/GVZ 日线 CSV 作为 Yahoo 限流兜底', () => {
    const vxn = parseCboeDailyCsv(
      [
        'DATE,OPEN,HIGH,LOW,CLOSE',
        '12/08/2026,31.880000,32.440000,30.180000,30.500000',
        '12/09/2026,30.740000,32.110000,28.560000,28.870000',
      ].join('\n'),
      '^VXN',
      '纳斯达克100恐慌指数 (VXN)',
    )
    expect(vxn.source).toBe('CBOE')
    expect(vxn.latest).toBe(28.87)
    expect(vxn.prevClose).toBe(30.5)
    expect(vxn.asOf).toBe('2026-12-09T00:00:00.000Z')
    expect(vxn.points).toHaveLength(2)

    const gvz = parseCboeDailyCsv(
      ['DATE,GVZ', '12/08/2026,29.640000', '12/09/2026,29.930000'].join('\n'),
      '^GVZ',
      '黄金波动率指数 (GVZ)',
    )
    expect(gvz.source).toBe('CBOE')
    expect(gvz.latest).toBe(29.93)
    expect(gvz.prevClose).toBe(29.64)
  })

  it('正确解析东财美债与新浪/东财美元指数的实时和历史数据', () => {
    const tnxQuote = parseEastmoneyMacroQuote({
      data: { f43: 4.8632, f58: '美国10年期国债收益率', f60: 4.8512, f86: 1_797_319_024 },
    })
    expect(tnxQuote?.latest).toBeCloseTo(4.8632, 4)
    expect(tnxQuote?.prevClose).toBeCloseTo(4.8512, 4)
    expect(tnxQuote?.source).toBe('EASTMONEY')
    expect(parseEastmoneyMacroQuote({ data: { f43: '-' } })).toBeNull()

    const tnxHist = parseEastmoneyUs10yHistory({
      result: {
        data: [
          { SOLAR_DATE: '2026-12-14 00:00:00', EMG00001310: 4.86 },
          { SOLAR_DATE: '2026-12-11 00:00:00', EMG00001310: 4.88 },
          { SOLAR_DATE: '2026-12-10 00:00:00', EMG00001310: null },
        ],
      },
    })
    expect(tnxHist).toEqual([
      { date: '2026-12-11', close: 4.88 },
      { date: '2026-12-14', close: 4.86 },
    ])

    const dxyLive = parseSinaDxyQuote(
      'var hq_str_DINIW="15:17:22,106.0080,106.0080,105.9211,1906,105.9194,106.0801,105.8895,106.0080,美元指数,2026-12-15";',
    )
    expect(dxyLive?.latest).toBeCloseTo(106.008, 3)
    expect(dxyLive?.prevClose).toBeCloseTo(105.9211, 4)
    expect(dxyLive?.source).toBe('SINA')
    expect(dxyLive?.asOf).toBe('2026-12-15T07:17:22.000Z')

    const dxyHist = parseSinaForexDailyKLine(
      'var _x=("2026-12-14,105.4903,105.3895,105.9636,105.9195,|2026-12-15,105.9160,105.8895,105.9908,105.9562");',
    )
    expect(dxyHist).toEqual([
      { date: '2026-12-14', close: 105.9195 },
      { date: '2026-12-15', close: 105.9562 },
    ])
  })

  it('独立评估宏观水位与纳指 200 日线风向，输出顺逆风与分批节奏提示', () => {
    const ndxPoints = makePoints(28_000, 0, 210) // MA200 = 28,000
    const headwind = evaluateMacroEnvironment(
      { ...makeSnap('^TNX', '10年期美债收益率', 4.86, makePoints(4.1, 0.015, 50)), prevClose: 4.85 },
      { ...makeSnap('DX-Y.NYB', '美元指数 (DXY)', 106.1, makePoints(101, 0.1, 50)), prevClose: 105.9 },
      makeSnap('^NDX', '纳斯达克100', 25_900, ndxPoints),
    )
    expect(headwind.tnx.level).toBe('PRESSURE')
    expect(headwind.tnx.deltaBps).toBe(1)
    expect(headwind.dxy.level).toBe('PRESSURE')
    expect(headwind.wind).toBe('HEADWIND')
    expect(headwind.windLabel).toBe('宏观双逆风')
    expect(headwind.ndxTrend?.belowMa200).toBe(true)
    expect(headwind.ndxTrend?.ma200Deviation).toBeCloseTo((25_900 - 28_000) / 28_000, 4)
    expect(headwind.pacingAdvice).toContain('跌破200日线')

    const tailwind = evaluateMacroEnvironment(
      makeSnap('^TNX', '10年期美债收益率', 3.35, makePoints(3.8, -0.01, 50)),
      makeSnap('DX-Y.NYB', '美元指数 (DXY)', 96.5, makePoints(101, -0.1, 50)),
      makeSnap('^NDX', '纳斯达克100', 29_500, ndxPoints),
    )
    expect(tailwind.tnx.level).toBe('LOOSE')
    expect(tailwind.dxy.level).toBe('LOOSE')
    expect(tailwind.wind).toBe('TAILWIND')
    expect(tailwind.windLabel).toBe('宏观顺风')
    expect(tailwind.ndxTrend?.belowMa200).toBe(false)

    const missing = evaluateMacroEnvironment(
      makeSnap('^TNX', '10年期美债收益率', null, []),
      makeSnap('DX-Y.NYB', '美元指数 (DXY)', null, []),
    )
    expect(missing.wind).toBe('UNAVAILABLE')
    expect(missing.tnx.level).toBe('UNAVAILABLE')
    expect(missing.dxy.level).toBe('UNAVAILABLE')
  })
})
