'use client'

import Link from 'next/link'
import { useMemo, useState } from 'react'
import {
  Area,
  CartesianGrid,
  ComposedChart,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { cx, fmtCNY, fmtDate, fmtNum, fmtPct } from '@/lib/format'
import { Empty, Tag } from '@/components/ui/ui'
import { TerminalIcon } from '@/components/ui/terminal-icon'
import type { GlobalMarketThermometerRaw } from '@/lib/market/thermometer-data'
import {
  buildBroadIndexRows,
  buildMarketExposureMatrix,
  buildSentimentHistoryWithTrades,
  cnnRatingLabel,
  computePortfolioThermometer,
  DEFAULT_DISCIPLINE_RULES,
  evaluateMacroEnvironment,
  evaluateVolatilityGauge,
  normalizeDisciplineRules,
  resolveDisciplineTier,
  simulateCashDeployment,
  temperatureZoneOf,
  type MarketBucketKey,
  type TemperatureZone,
  type ThermometerDisciplineRules,
  type ThermometerHolding,
  type ThermometerPricePoint,
  type TradeMarkerInput,
} from '@/lib/engine/market-thermometer'

interface ThermometerWorkspaceProps {
  initialRaw: GlobalMarketThermometerRaw
  holdings: ThermometerHolding[]
  priceSeriesEntries: Array<[string, ThermometerPricePoint[]]>
  trades: TradeMarkerInput[]
  initialRules: ThermometerDisciplineRules
  canWrite: boolean
}

function zoneTone(zone: TemperatureZone | null): 'info' | 'down' | 'dim' | 'amber' | 'up' {
  switch (zone) {
    case 'FREEZING': return 'info'
    case 'COOL': return 'down'
    case 'WARM': return 'amber'
    case 'OVERHEATED': return 'up'
    default: return 'dim'
  }
}

function sentimentTone(level: string | null): 'info' | 'down' | 'dim' | 'amber' | 'up' {
  switch (level) {
    case 'EXTREME_FEAR': return 'info'
    case 'FEAR': return 'down'
    case 'GREED': return 'amber'
    case 'EXTREME_GREED': return 'up'
    default: return 'dim'
  }
}

function tempColor(temp: number | null): string {
  if (temp == null) return 'var(--color-ink-faint)'
  if (temp < 20) return '#2563eb'
  if (temp < 35) return '#16a34a'
  if (temp < 65) return '#64748b'
  if (temp < 80) return '#d97706'
  return '#dc2626'
}

/** 半圆温度刻度盘（SVG，0°=极度恐慌，100°=极度过热） */
function SemiGaugeDial({
  temperature,
  displayValue,
  displaySub,
  ariaLabel,
}: {
  temperature: number | null
  displayValue: string
  displaySub: string
  ariaLabel: string
}) {
  const clamped = temperature != null ? Math.min(100, Math.max(0, temperature)) : 50
  const angleDeg = 180 - (clamped / 100) * 180
  const rad = (angleDeg * Math.PI) / 180
  const cxPos = 80
  const cyPos = 76
  const r = 60
  const needleX = cxPos + Math.cos(rad) * (r - 10)
  const needleY = cyPos - Math.sin(rad) * (r - 10)

  return (
    <div className="thermo-dial-wrap" role="meter" aria-label={ariaLabel} aria-valuemin={0} aria-valuemax={100} aria-valuenow={temperature ?? 0}>
      <svg className="thermo-dial-svg" viewBox="0 0 160 88" aria-hidden="true">
        <defs>
          <linearGradient id="thermo-arc-grad" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#2563eb" />
            <stop offset="28%" stopColor="#16a34a" />
            <stop offset="52%" stopColor="#94a3b8" />
            <stop offset="76%" stopColor="#d97706" />
            <stop offset="100%" stopColor="#dc2626" />
          </linearGradient>
        </defs>
        <path
          d="M 20 76 A 60 60 0 0 1 140 76"
          fill="none"
          stroke="var(--color-line)"
          strokeWidth="10"
          strokeLinecap="round"
        />
        <path
          d="M 20 76 A 60 60 0 0 1 140 76"
          fill="none"
          stroke="url(#thermo-arc-grad)"
          strokeWidth="10"
          strokeLinecap="round"
          opacity={temperature != null ? 0.92 : 0.25}
        />
        {temperature != null && (
          <>
            <line
              x1={cxPos}
              y1={cyPos}
              x2={needleX}
              y2={needleY}
              stroke="var(--color-ink)"
              strokeWidth="2.4"
              strokeLinecap="round"
            />
            <circle cx={cxPos} cy={cyPos} r="4.5" fill="var(--color-ink)" />
          </>
        )}
      </svg>
      <strong className="thermo-dial-value num">{displayValue}</strong>
      <span className="thermo-dial-sub num">{displaySub}</span>
    </div>
  )
}

const BUCKET_SHORT: Record<MarketBucketKey, string> = {
  US_TECH: '美股/纳指',
  CN_EQUITY: 'A 股',
  HK_EQUITY: '港股',
  GOLD: '黄金',
  CASH: '现金',
}

function macroSourceLabel(source: string): string {
  switch (source) {
    case 'EASTMONEY': return '东财'
    case 'SINA': return '新浪'
    case 'YAHOO': return 'Yahoo'
    case 'CBOE': return 'CBOE'
    case 'SIMULATED': return '模拟'
    default: return source
  }
}

function formatBpsDelta(bps: number | null): string | null {
  if (bps == null || !Number.isFinite(bps)) return null
  const sign = bps > 0 ? '+' : ''
  return `${sign}${bps.toFixed(1)}bp`
}

export function ThermometerWorkspace({
  initialRaw,
  holdings,
  priceSeriesEntries,
  trades,
  initialRules,
  canWrite,
}: ThermometerWorkspaceProps) {
  const [raw, setRaw] = useState<GlobalMarketThermometerRaw>(initialRaw)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshMsg, setRefreshMsg] = useState<string | null>(null)
  const [showCnnDetail, setShowCnnDetail] = useState(false)
  const [indexFilter, setIndexFilter] = useState<'ALL' | 'HELD' | 'GREEN' | 'RED'>('ALL')
  const [holdingSort, setHoldingSort] = useState<'weight' | 'temp-asc' | 'temp-desc'>('temp-asc')
  const [chartSeries, setChartSeries] = useState<'CNN' | 'VXN' | 'VIX'>('VXN')
  const [expandedBucket, setExpandedBucket] = useState<MarketBucketKey | null>(null)

  // 自定义纪律规则（支持持久化到 User.preferences）
  const [rules, setRules] = useState<ThermometerDisciplineRules>(initialRules)
  const [savingRules, setSavingRules] = useState(false)
  const [rulesNotice, setRulesNotice] = useState<string | null>(null)

  const priceSeriesMap = useMemo(
    () => new Map<string, ThermometerPricePoint[]>(priceSeriesEntries),
    [priceSeriesEntries],
  )

  const vxn = useMemo(() => evaluateVolatilityGauge('vxn', raw.gauges.vxn), [raw.gauges.vxn])
  const vix = useMemo(() => evaluateVolatilityGauge('vix', raw.gauges.vix), [raw.gauges.vix])
  const gvz = useMemo(() => evaluateVolatilityGauge('gvz', raw.gauges.gvz), [raw.gauges.gvz])
  const macro = useMemo(
    () => evaluateMacroEnvironment(raw.gauges.tnx, raw.gauges.dxy, raw.indices['^NDX']),
    [raw.gauges.tnx, raw.gauges.dxy, raw.indices],
  )
  const cnnMeta = useMemo(() => cnnRatingLabel(raw.cnn.score), [raw.cnn.score])

  const broadIndices = useMemo(
    () => buildBroadIndexRows(raw, holdings, rules),
    [raw, holdings, rules],
  )

  const matrix = useMemo(
    () => buildMarketExposureMatrix(holdings, broadIndices, { vxn, vix, gvz }, raw.cnn.score, rules),
    [holdings, broadIndices, vxn, vix, gvz, raw.cnn.score, rules],
  )

  const portfolioThermometer = useMemo(
    () => computePortfolioThermometer(holdings, priceSeriesMap, rules),
    [holdings, priceSeriesMap, rules],
  )

  const defaultDeploy = useMemo(() => {
    if (matrix.cashTotalCny >= 100_000) return Math.round((matrix.cashTotalCny * 0.2) / 1000) * 1000
    if (matrix.cashTotalCny > 0) return Math.round(matrix.cashTotalCny * 0.5)
    return 20_000
  }, [matrix.cashTotalCny])

  const [deployInput, setDeployInput] = useState<string>(String(defaultDeploy))
  const deployAmount = useMemo(() => {
    const n = Number(deployInput)
    return Number.isFinite(n) && n >= 0 ? n : 0
  }, [deployInput])

  const cashPlan = useMemo(
    () => simulateCashDeployment(deployAmount, matrix.rows, rules),
    [deployAmount, matrix.rows, rules],
  )

  const historyData = useMemo(
    () => buildSentimentHistoryWithTrades(raw.cnn.history, raw.gauges.vxn.points, raw.gauges.vix.points, trades),
    [raw.cnn.history, raw.gauges.vxn.points, raw.gauges.vix.points, trades],
  )

  const chartPoints = useMemo(() => {
    return historyData.map((pt) => {
      const value = chartSeries === 'CNN' ? pt.cnnScore : chartSeries === 'VXN' ? pt.vxn : pt.vix
      return {
        ...pt,
        value,
        buyDot: pt.buyAmountCny > 0 && value != null ? value : null,
        sellDot: pt.sellAmountCny > 0 && value != null ? value : null,
      }
    }).filter((pt) => pt.value != null)
  }, [historyData, chartSeries])

  // 极端情绪横幅检测
  const extremeAlert = useMemo(() => {
    const fearMarkets = matrix.rows.filter((r) => r.bucket !== 'CASH' && r.isExtremeFear)
    if (fearMarkets.length > 0) {
      const top = fearMarkets[0]
      return {
        kind: 'FEAR' as const,
        title: `${top.label}进入极度恐慌区（${top.sentimentDetail}）`,
        detail: `你当前在该方向持仓 ${fmtCNY(top.valueCny)}（占可投资 ${fmtPct(top.weightOfInvestable)}），手头可用现金弹药 ${fmtCNY(matrix.cashTotalCny)}（${fmtPct(matrix.cashRatio)}），可结合下方纪律与试算器规划分批低吸。`,
      }
    }
    const hotMarkets = matrix.rows.filter((r) => r.bucket !== 'CASH' && r.isOverheated && r.valueCny > 0)
    if (hotMarkets.length > 0) {
      const top = hotMarkets[0]
      return {
        kind: 'GREED' as const,
        title: `${top.label}处于过热贪婪区（${top.marketTemperature?.toFixed(1)}°）`,
        detail: `你当前在该方向持仓 ${fmtCNY(top.valueCny)}（占可投资 ${fmtPct(top.weightOfInvestable)}），可关注分批止盈或停止高位追涨。`,
      }
    }
    return null
  }, [matrix])

  const portfolioTier = useMemo(
    () => (portfolioThermometer.weightedTemperature != null ? resolveDisciplineTier(portfolioThermometer.weightedTemperature, rules) : null),
    [portfolioThermometer.weightedTemperature, rules],
  )

  const aShareZone = useMemo(
    () => (matrix.aShareTemperature != null ? temperatureZoneOf(matrix.aShareTemperature, rules) : null),
    [matrix.aShareTemperature, rules],
  )

  const goldRow = useMemo(() => broadIndices.find((r) => r.symbol === 'AU9999') ?? null, [broadIndices])
  const goldZone = useMemo(
    () => (goldRow?.temperature != null ? temperatureZoneOf(goldRow.temperature, rules) : null),
    [goldRow, rules],
  )

  const filteredIndices = useMemo(() => {
    if (indexFilter === 'HELD') return broadIndices.filter((r) => r.matchedValueCny > 0)
    if (indexFilter === 'GREEN') return broadIndices.filter((r) => r.trafficLight === 'GREEN')
    if (indexFilter === 'RED') return broadIndices.filter((r) => r.trafficLight === 'RED')
    return broadIndices
  }, [broadIndices, indexFilter])

  const sortedHoldings = useMemo(() => {
    const list = [...portfolioThermometer.items]
    if (holdingSort === 'temp-asc') return list.sort((a, b) => a.temperature - b.temperature)
    if (holdingSort === 'temp-desc') return list.sort((a, b) => b.temperature - a.temperature)
    return list.sort((a, b) => b.weight - a.weight)
  }, [portfolioThermometer.items, holdingSort])

  async function handleRefresh() {
    setRefreshing(true)
    setRefreshMsg(null)
    try {
      const res = await fetch('/api/thermometer?refresh=1', { cache: 'no-store' })
      const json = (await res.json()) as { ok?: boolean; data?: GlobalMarketThermometerRaw; error?: string }
      if (!res.ok || !json.ok || !json.data) throw new Error(json.error ?? '刷新失败')
      setRaw(json.data)
      setRefreshMsg('已更新最新市场情绪与估值')
    } catch (err) {
      setRefreshMsg(err instanceof Error ? err.message : '刷新失败，请稍后重试')
    } finally {
      setRefreshing(false)
    }
  }

  async function handleSaveRules() {
    setSavingRules(true)
    setRulesNotice(null)
    try {
      const normalized = normalizeDisciplineRules(rules)
      const res = await fetch('/api/account/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ thermometerRules: normalized }),
      })
      const json = (await res.json()) as { ok?: boolean; error?: string }
      if (!res.ok || !json.ok) throw new Error(json.error ?? '保存失败')
      setRules(normalized)
      setRulesNotice('已保存至个人偏好，下次打开自动沿用')
    } catch (err) {
      setRulesNotice(err instanceof Error ? err.message : '保存失败')
    } finally {
      setSavingRules(false)
    }
  }

  function updateMultiplier(idx: number, val: string) {
    const n = Number(val)
    if (!Number.isFinite(n)) return
    setRules((prev) => {
      const next: [number, number, number, number, number] = [...prev.dcaMultipliers]
      next[idx] = Math.max(0, Math.min(5, n))
      return { ...prev, dcaMultipliers: next }
    })
  }

  function updateEquityTarget(idx: number, val: string) {
    const n = Number(val)
    if (!Number.isFinite(n)) return
    setRules((prev) => {
      const next: [number, number, number, number, number] = [...prev.equityTargets]
      next[idx] = Math.max(0, Math.min(100, Math.round(n)))
      return { ...prev, equityTargets: next }
    })
  }

  const tierRows = [
    { idx: 0, label: '冰点恐慌', range: `< ${rules.extremeFearMax}°`, tone: 'info' as const },
    { idx: 1, label: '偏冷低估', range: `${rules.extremeFearMax}° – ${rules.fearMax}°`, tone: 'down' as const },
    { idx: 2, label: '常温均衡', range: `${rules.fearMax}° – ${rules.neutralMax}°`, tone: 'dim' as const },
    { idx: 3, label: '偏热谨慎', range: `${rules.neutralMax}° – ${rules.greedMax}°`, tone: 'amber' as const },
    { idx: 4, label: '过热贪婪', range: `≥ ${rules.greedMax}°`, tone: 'up' as const },
  ]

  return (
    <div className="thermo-page">
      {/* 顶部标题与刷新操作 */}
      <header className="thermo-header-bar">
        <div>
          <h1 className="page-title">市场温度计</h1>
          <p className="page-description">
            全球恐慌情绪与宽基温度对照持仓，指导投资操作。
          </p>
        </div>
        <div className="thermo-header-actions">
          {raw.simulated && <Tag tone="amber">模拟行情环境</Tag>}
          <span className="thermo-updated-at num">
            更新于 {raw.fetchedAt.slice(0, 16).replace('T', ' ')}
          </span>
          {refreshMsg && <span className="thermo-updated-at">{refreshMsg}</span>}
          <Link href="/thermometer/qdii" className="thermo-refresh-btn">
            <span>QDII 溢价</span>
          </Link>
          <button
            type="button"
            className="thermo-refresh-btn"
            onClick={handleRefresh}
            disabled={refreshing}
          >
            <TerminalIcon name="refresh" width={14} height={14} />
            <span>{refreshing ? '刷新中…' : '刷新市场情绪'}</span>
          </button>
        </div>
      </header>

      {/* 极端恐慌 / 过热顶部警示条 */}
      {extremeAlert && (
        <section
          className={cx('thermo-alert-banner', extremeAlert.kind === 'GREED' && 'is-overheated')}
          role="status"
          aria-label="极端市场情绪提醒"
        >
          <div className="thermo-alert-copy">
            <strong>{extremeAlert.title}</strong>
            <span>{extremeAlert.detail}</span>
          </div>
          {canWrite && (
            <Link href="/transactions#new-entry" className="thermo-save-btn">
              去记录操作 →
            </Link>
          )}
        </section>
      )}

      {/* 第 1 层：全球 4 大恐慌与情绪仪表盘 */}
      <section className="thermo-gauges-grid" aria-label="全球市场恐慌与情绪仪表盘">
        {/* Card 1: 纳斯达克 100 恐慌指数 VXN */}
        <article className={cx('thermo-gauge-card', vxn.isExtremeFear && 'is-extreme-fear', vxn.isExtremeGreed && 'is-extreme-greed')}>
          <div className="thermo-gauge-head">
            <div>
              <h2>纳斯达克恐慌指数 (VXN)</h2>
              <small className="num">CBOE ^VXN · 科技股波动预期</small>
            </div>
            <Tag tone={sentimentTone(vxn.level)}>{vxn.levelLabel}</Tag>
          </div>
          <SemiGaugeDial
            temperature={vxn.temperature}
            displayValue={vxn.latest != null ? vxn.latest.toFixed(2) : '—'}
            displaySub={
              vxn.changePct != null
                ? `日变 ${fmtPct(vxn.changePct, { sign: true })} · 折合 ${vxn.temperature?.toFixed(0)}°`
                : vxn.error ?? '数据暂不可用'
            }
            ariaLabel="纳斯达克恐慌指数温度"
          />
          <div className="thermo-gauge-stats num">
            <div><span>52周分位</span><b>{vxn.percentile52w != null ? fmtPct(vxn.percentile52w) : '—'}</b></div>
            <div><span>vs 50日均线</span><b>{vxn.ma50Deviation != null ? fmtPct(vxn.ma50Deviation, { sign: true }) : '—'}</b></div>
          </div>
          <p className="thermo-gauge-hint">{vxn.thresholdHint}</p>
        </article>

        {/* Card 2: CNN 美股恐贪 + VIX */}
        <article
          className={cx(
            'thermo-gauge-card',
            (cnnMeta.level === 'EXTREME_FEAR' || vix.isExtremeFear) && 'is-extreme-fear',
            cnnMeta.level === 'EXTREME_GREED' && 'is-extreme-greed',
          )}
        >
          <div className="thermo-gauge-head">
            <div>
              <h2>美股恐贪指数 (CNN + VIX)</h2>
              <small className="num">
                {raw.cnn.source === 'CNN'
                  ? 'CNN 7 维综合'
                  : raw.cnn.source === 'SYNTHETIC_FALLBACK'
                    ? 'VIX/VXN 合成降级'
                    : '情绪源暂不可用'}
              </small>
            </div>
            <Tag tone={sentimentTone(cnnMeta.level)}>{cnnMeta.label}</Tag>
          </div>
          <SemiGaugeDial
            temperature={raw.cnn.score}
            displayValue={raw.cnn.score != null ? `${Math.round(raw.cnn.score)}` : '—'}
            displaySub={
              vix.latest != null
                ? `标普 VIX ${vix.latest.toFixed(2)}（${vix.levelLabel}）`
                : '满分 100 · 越低越恐慌'
            }
            ariaLabel="CNN 美股恐贪指数"
          />
          <div className="thermo-gauge-stats num">
            <div><span>1周前</span><b>{raw.cnn.previous1Week != null ? Math.round(raw.cnn.previous1Week) : '—'}</b></div>
            <div><span>1月前</span><b>{raw.cnn.previous1Month != null ? Math.round(raw.cnn.previous1Month) : '—'}</b></div>
          </div>
          {raw.cnn.indicators.length > 0 ? (
            <button
              type="button"
              className="thermo-cnn-toggle"
              aria-expanded={showCnnDetail}
              onClick={() => setShowCnnDetail((v) => !v)}
            >
              {showCnnDetail ? '收起 CNN 7 项子指标 ▲' : '展开 CNN 7 项子指标明细 ▼'}
            </button>
          ) : (
            <p className="thermo-gauge-hint">{vix.thresholdHint}</p>
          )}
        </article>

        {/* Card 3: A 股市场综合温度 */}
        <article
          className={cx(
            'thermo-gauge-card',
            aShareZone?.zone === 'FREEZING' && 'is-extreme-fear',
            aShareZone?.zone === 'OVERHEATED' && 'is-extreme-greed',
          )}
        >
          <div className="thermo-gauge-head">
            <div>
              <h2>A 股宽基综合温度</h2>
              <small>
                {raw.valuationSource === 'DANJUAN' ? 'PE/PB 估值分位 + 趋势综合' : '250日趋势纯价格温度'}
              </small>
            </div>
            <Tag tone={zoneTone(aShareZone?.zone ?? null)}>{aShareZone?.label ?? '暂不可用'}</Tag>
          </div>
          <SemiGaugeDial
            temperature={matrix.aShareTemperature}
            displayValue={matrix.aShareTemperature != null ? `${matrix.aShareTemperature.toFixed(1)}°` : '—'}
            displaySub="沪深300 / 中证500 / 创业板 / 科创50"
            ariaLabel="A股市场综合温度"
          />
          <div className="thermo-gauge-stats num">
            <div>
              <span>沪深300 PE</span>
              <b>{raw.valuations.sh000300?.pe != null ? raw.valuations.sh000300.pe.toFixed(1) : '—'}</b>
            </div>
            <div>
              <span>PE 历史分位</span>
              <b>{raw.valuations.sh000300?.pePercentile != null ? fmtPct(raw.valuations.sh000300.pePercentile) : '—'}</b>
            </div>
          </div>
          <p className="thermo-gauge-hint">&lt;20° 冰点播种 · 35°–65° 常态 · ≥80° 过热止盈</p>
        </article>

        {/* Card 4: 黄金与宏观流动性 */}
        <article className="thermo-gauge-card">
          <div className="thermo-gauge-head">
            <div>
              <h2>黄金与宏观水位</h2>
              <small className="num">Au99.99 近3年趋势 · GVZ / 美债 / 美元</small>
            </div>
            <Tag tone={zoneTone(goldZone?.zone ?? null)}>{goldZone?.label ?? gvz.levelLabel}</Tag>
          </div>
          <SemiGaugeDial
            temperature={goldRow?.temperature ?? gvz.temperature}
            displayValue={goldRow?.temperature != null ? `${goldRow.temperature.toFixed(1)}°` : (gvz.latest != null ? gvz.latest.toFixed(1) : '—')}
            displaySub={
              goldRow?.latest != null
                ? `Au99.99 ¥${goldRow.latest.toFixed(1)}/克 · GVZ ${gvz.latest != null ? gvz.latest.toFixed(1) : '—'}`
                : '黄金波动率参考'
            }
            ariaLabel="黄金市场温度"
          />
          <div className="thermo-gauge-stats num">
            <div
              title={
                macro.tnx.latest != null
                  ? `10Y 美债 ${macro.tnx.latest.toFixed(2)}%（${macro.tnx.levelLabel}）${
                      macro.tnx.deltaBps != null ? ` · 日变 ${formatBpsDelta(macro.tnx.deltaBps)}` : ''
                    }${macro.tnx.percentile52w != null ? ` · 近1年分位 ${fmtPct(macro.tnx.percentile52w)}` : ''} · 来源 ${macroSourceLabel(macro.tnx.source)}`
                  : '10Y 美债收益率暂不可用'
              }
            >
              <span>10Y 美债</span>
              <span className="thermo-macro-inline">
                <b>{macro.tnx.latest != null ? `${macro.tnx.latest.toFixed(2)}%` : '—'}</b>
                {macro.tnx.level !== 'UNAVAILABLE' && (
                  <em className={cx('thermo-macro-pill', `is-${macro.tnx.tone}`)}>{macro.tnx.shortBadge}</em>
                )}
              </span>
            </div>
            <div
              title={
                macro.dxy.latest != null
                  ? `美元指数 ${macro.dxy.latest.toFixed(2)}（${macro.dxy.levelLabel}）${
                      macro.dxy.changePct != null ? ` · 日变 ${fmtPct(macro.dxy.changePct, { sign: true })}` : ''
                    }${macro.dxy.percentile52w != null ? ` · 近1年分位 ${fmtPct(macro.dxy.percentile52w)}` : ''} · 来源 ${macroSourceLabel(macro.dxy.source)}`
                  : '美元指数暂不可用'
              }
            >
              <span>美元指数</span>
              <span className="thermo-macro-inline">
                <b>{macro.dxy.latest != null ? macro.dxy.latest.toFixed(1) : '—'}</b>
                {macro.dxy.level !== 'UNAVAILABLE' && (
                  <em className={cx('thermo-macro-pill', `is-${macro.dxy.tone}`)}>{macro.dxy.shortBadge}</em>
                )}
              </span>
            </div>
          </div>
          <p className="thermo-gauge-hint num">
            {goldRow?.percentile250 != null && (
              <span className="thermo-gauge-hint-line">
                近3年分位 {fmtPct(goldRow.percentile250)}
                {goldRow.drawdownFrom1yHigh != null
                  ? ` · 较年内高点 ${fmtPct(goldRow.drawdownFrom1yHigh, { sign: true })}`
                  : ''}
              </span>
            )}
            <span className="thermo-macro-verdict">
              <strong className={cx('thermo-macro-verdict-tag', `is-${macro.windTone}`)}>{macro.windLabel}</strong>
              <span>{macro.cardSummary}</span>
            </span>
          </p>
        </article>
      </section>

      {/* 宏观水位与趋势风向（独立于便宜度温度，回答顺逆风与分批节奏） */}
      <section className="section-panel thermo-macro-panel" aria-label="宏观水位与趋势风向解读">
        <header>
          <div className="flywheel-head-left">
            <h2>宏观水位与趋势风向</h2>
            <Tag tone={macro.windTone}>{macro.windLabel}</Tag>
          </div>
          <span className="thermo-macro-scope">独立于温度分 · 用于调节分批节奏</span>
        </header>
        <div className="thermo-macro-grid">
          <div className="thermo-macro-card">
            <div className="thermo-macro-card-head">
              <span>10Y 美债收益率</span>
              <Tag tone={macro.tnx.tone}>{macro.tnx.levelLabel}</Tag>
            </div>
            <div className="thermo-macro-card-val num">
              <strong>{macro.tnx.latest != null ? `${macro.tnx.latest.toFixed(2)}%` : '—'}</strong>
              {macro.tnx.deltaBps != null && (
                <span className={macro.tnx.deltaBps >= 0 ? 'text-up' : 'text-down'}>
                  {formatBpsDelta(macro.tnx.deltaBps)}
                </span>
              )}
            </div>
            <p className="thermo-macro-card-desc">{macro.tnx.summary}</p>
            <div className="thermo-macro-card-meta num">
              <span>近1年分位 {macro.tnx.percentile52w != null ? fmtPct(macro.tnx.percentile52w) : '—'}</span>
              <span>来源 {macroSourceLabel(macro.tnx.source)}</span>
            </div>
          </div>

          <div className="thermo-macro-card">
            <div className="thermo-macro-card-head">
              <span>美元指数 DXY</span>
              <Tag tone={macro.dxy.tone}>{macro.dxy.levelLabel}</Tag>
            </div>
            <div className="thermo-macro-card-val num">
              <strong>{macro.dxy.latest != null ? macro.dxy.latest.toFixed(2) : '—'}</strong>
              {macro.dxy.changePct != null && (
                <span className={macro.dxy.changePct >= 0 ? 'text-up' : 'text-down'}>
                  {fmtPct(macro.dxy.changePct, { sign: true })}
                </span>
              )}
            </div>
            <p className="thermo-macro-card-desc">{macro.dxy.summary}</p>
            <div className="thermo-macro-card-meta num">
              <span>近1年分位 {macro.dxy.percentile52w != null ? fmtPct(macro.dxy.percentile52w) : '—'}</span>
              <span>来源 {macroSourceLabel(macro.dxy.source)}</span>
            </div>
          </div>

          <div className="thermo-macro-card">
            <div className="thermo-macro-card-head">
              <span>纳指100 · 200日线</span>
              <Tag tone={macro.ndxTrend?.tone ?? 'dim'}>{macro.ndxTrend?.statusLabel ?? '暂不可用'}</Tag>
            </div>
            <div className="thermo-macro-card-val num">
              <strong>
                {macro.ndxTrend?.ma200Deviation != null
                  ? fmtPct(macro.ndxTrend.ma200Deviation, { sign: true })
                  : '—'}
              </strong>
              {macro.ndxTrend?.latest != null && (
                <span className="thermo-macro-subval">现价 {fmtNum(macro.ndxTrend.latest, 0)}</span>
              )}
            </div>
            <p className="thermo-macro-card-desc">
              {macro.ndxTrend?.ma200 != null
                ? macro.ndxTrend.belowMa200
                  ? '价格位于长期年线下方，左侧低吸宜分批'
                  : '价格位于长期年线上方，多头结构完整'
                : '等待纳指日线补齐后判定长期趋势'}
            </p>
            <div className="thermo-macro-card-meta num">
              <span>200日均线 {macro.ndxTrend?.ma200 != null ? fmtNum(macro.ndxTrend.ma200, 0) : '—'}</span>
              <span>长期牛熊分界参考</span>
            </div>
          </div>
        </div>
        <div className="thermo-macro-advice">
          <Tag tone={macro.windTone}>节奏参考</Tag>
          <span>{macro.pacingAdvice}</span>
        </div>
      </section>

      {/* 可展开的 CNN 7 项子指标明细 */}
      {showCnnDetail && raw.cnn.indicators.length > 0 && (
        <section className="section-panel" aria-label="CNN 恐贪指数七项子指标">
          <header>
            <h2>CNN 美股恐贪指数 · 7 项底层维度</h2>
            <span className="num">0 极度恐慌 → 100 极度贪婪</span>
          </header>
          <div className="thermo-cnn-subgrid">
            {raw.cnn.indicators.map((ind) => {
              const meta = cnnRatingLabel(ind.score)
              return (
                <div key={ind.key} className="thermo-cnn-subcard">
                  <span>{ind.label}</span>
                  <div className="thermo-cnn-subcard-row">
                    <strong className="num">{ind.score != null ? ind.score.toFixed(1) : '—'}</strong>
                    <Tag tone={sentimentTone(meta.level)}>{meta.label}</Tag>
                  </div>
                  <div className="thermo-cnn-bar" aria-hidden="true">
                    <i style={{ width: `${Math.min(100, Math.max(0, ind.score ?? 0))}%`, background: tempColor(ind.score) }} />
                  </div>
                </div>
              )
            })}
          </div>
        </section>
      )}

      {/* 第 2 层：我的仓位与现金弹药总控台 */}
      <section className="instrument-kpi-strip parallel-kpi-strip" aria-label="个人仓位与现金弹药总览">
        <div className="instrument-kpi-cell is-hero">
          <span>我的组合加权温度</span>
          <strong className="num">
            {portfolioThermometer.weightedTemperature != null ? `${portfolioThermometer.weightedTemperature.toFixed(1)}°` : '—'}
          </strong>
          <small>
            {portfolioThermometer.zoneLabel} · 覆盖 {fmtPct(portfolioThermometer.coverageWeight)} 非现金市值
          </small>
        </div>
        <div className="instrument-kpi-cell">
          <span>可用现金弹药</span>
          <strong className="num text-accent">{fmtCNY(matrix.cashTotalCny)}</strong>
          <small className="num">占可投资资产 {fmtPct(matrix.cashRatio)}</small>
        </div>
        <div className="instrument-kpi-cell">
          <span>当前权益与风险仓位</span>
          <strong className="num">{fmtPct(matrix.equityRatio)}</strong>
          <small className="num">
            当前温度建议上限 {portfolioTier ? `${portfolioTier.equityTargetPct}%` : '—'}
          </small>
        </div>
        <div className="instrument-kpi-cell">
          <span>当前组合定投系数</span>
          <strong className="num">
            {portfolioTier ? `${portfolioTier.dcaMultiplier}x` : '—'}
          </strong>
          <small>{portfolioTier ? portfolioTier.label : '等待样本'}</small>
        </div>
      </section>

      {/* 「市场温度 × 我的持仓」对照矩阵 */}
      <section className="section-panel" aria-labelledby="thermo-matrix-title">
        <header>
          <div>
            <h2 id="thermo-matrix-title">市场温度 × 我的持仓对照矩阵</h2>
          </div>
          <span className="num">可投资组合合计 {fmtCNY(matrix.investableTotalCny)}（不含房产与低流动性资产）</span>
        </header>
        <div className="overview-holdings-scroll">
          <table className="overview-holdings-table">
            <thead>
              <tr>
                <th>市场方向</th>
                <th className="text-right">当前市场温度</th>
                <th className="text-right">我的持仓市值</th>
                <th className="text-right">占可投资比例</th>
                <th className="text-right">未实现盈亏</th>
                <th>纪律操作参考</th>
                <th className="text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              {matrix.rows.map((row) => {
                const isExpanded = expandedBucket === row.bucket
                return (
                  <tr key={row.bucket}>
                    <td>
                      <div className="overview-holding-link">
                        <span>{row.label}</span>
                        <small>{row.sentimentDetail}</small>
                      </div>
                      {isExpanded && row.holdings.length > 0 && (
                        <div className="thermo-matrix-holdings">
                          {row.holdings.map((h) => (
                            <Link key={h.assetId} href={`/positions/${h.assetId}`} className="thermo-holding-chip">
                              <span>{h.name}</span>
                              <b className="num">{fmtCNY(h.valueCny)}</b>
                            </Link>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="num text-right">
                      {row.marketTemperature != null ? (
                        <span className="thermometer-cell-bar">
                          <b>{row.marketTemperature.toFixed(1)}°</b>
                          <Tag tone={row.actionTone}>{row.sentimentLabel}</Tag>
                        </span>
                      ) : (
                        <Tag tone="dim">{row.sentimentLabel}</Tag>
                      )}
                    </td>
                    <td className="num text-right">
                      <strong>{fmtCNY(row.valueCny)}</strong>
                      {row.holdingCount > 0 && (
                        <div>
                          <button
                            type="button"
                            className="thermo-preset-pill"
                            style={{ marginTop: 4, height: 22, fontSize: 11 }}
                            onClick={() => setExpandedBucket(isExpanded ? null : row.bucket)}
                          >
                            {isExpanded ? `收起 ${row.holdingCount} 项` : `展开 ${row.holdingCount} 项`}
                          </button>
                        </div>
                      )}
                    </td>
                    <td className="num text-right">{fmtPct(row.weightOfInvestable)}</td>
                    <td className={cx('num text-right', row.unrealizedCny >= 0 ? 'text-up' : 'text-down')}>
                      {row.bucket === 'CASH' ? '—' : (
                        <>
                          <div>{fmtCNY(row.unrealizedCny, { sign: true })}</div>
                          {row.unrealizedPct != null && <small>{fmtPct(row.unrealizedPct, { sign: true })}</small>}
                        </>
                      )}
                    </td>
                    <td>
                      <Tag tone={row.actionTone}>{row.actionVerdict}</Tag>
                    </td>
                    <td className="text-right">
                      {canWrite ? (
                        <Link href="/transactions#new-entry" className="thermo-action-link">
                          记一笔 →
                        </Link>
                      ) : (
                        <Link href="/positions" className="thermo-action-link">
                          看持仓 →
                        </Link>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* 第 3 层：主流宽基估值与温度红绿灯 */}
      <section className="section-panel" aria-labelledby="thermo-broad-title">
        <header>
          <div className="flywheel-head-left">
            <h2 id="thermo-broad-title">主流宽基估值与温度红绿灯</h2>
            <Tag tone="dim">
              {raw.valuationSource === 'DANJUAN' ? '估值分位 60% + 趋势 40%' : '纯价格趋势口径'}
            </Tag>
          </div>
          <div className="overview-curve-tabs" role="group" aria-label="宽基筛选">
            <button type="button" aria-pressed={indexFilter === 'ALL'} onClick={() => setIndexFilter('ALL')}>
              全部 ({broadIndices.length})
            </button>
            <button type="button" aria-pressed={indexFilter === 'HELD'} onClick={() => setIndexFilter('HELD')}>
              我已持有 ({broadIndices.filter((r) => r.matchedValueCny > 0).length})
            </button>
            <button type="button" aria-pressed={indexFilter === 'GREEN'} onClick={() => setIndexFilter('GREEN')}>
              绿灯低估 ({broadIndices.filter((r) => r.trafficLight === 'GREEN').length})
            </button>
            <button type="button" aria-pressed={indexFilter === 'RED'} onClick={() => setIndexFilter('RED')}>
              红灯过热 ({broadIndices.filter((r) => r.trafficLight === 'RED').length})
            </button>
          </div>
        </header>

        {filteredIndices.length === 0 ? (
          <Empty>当前筛选条件下暂无宽基指数。</Empty>
        ) : (
          <div className="overview-holdings-scroll">
            <table className="overview-holdings-table">
              <thead>
                <tr>
                  <th>宽基指数</th>
                  <th className="text-right">最新点位 / 涨跌</th>
                  <th className="text-right">综合温度</th>
                  <th className="text-right">PE / 分位</th>
                  <th className="text-right">PB / 分位</th>
                  <th className="text-right">1年分位 / 偏离120日线</th>
                  <th>红绿灯</th>
                  <th>我关联的持仓</th>
                </tr>
              </thead>
              <tbody>
                {filteredIndices.map((idx) => (
                  <tr key={idx.symbol}>
                    <td>
                      <div className="overview-holding-link">
                        <span>{idx.name}</span>
                        <small className="num">{idx.marketLabel} · {idx.symbol}</small>
                      </div>
                    </td>
                    <td className="num text-right">
                      <div>{idx.latest != null ? fmtNum(idx.latest, 2) : '—'}</div>
                      {idx.changePct != null && (
                        <small className={idx.changePct >= 0 ? 'text-up' : 'text-down'}>
                          {fmtPct(idx.changePct, { sign: true })}
                        </small>
                      )}
                    </td>
                    <td className="num text-right">
                      {idx.temperature != null ? (
                        <strong style={{ color: tempColor(idx.temperature) }}>{idx.temperature.toFixed(1)}°</strong>
                      ) : '—'}
                    </td>
                    <td className="num text-right">
                      {idx.pe != null ? (
                        <>
                          <div>{idx.pe.toFixed(1)}</div>
                          {idx.pePercentile != null && <small>{fmtPct(idx.pePercentile)}</small>}
                        </>
                      ) : '—'}
                    </td>
                    <td className="num text-right">
                      {idx.pb != null ? (
                        <>
                          <div>{idx.pb.toFixed(2)}</div>
                          {idx.pbPercentile != null && <small>{fmtPct(idx.pbPercentile)}</small>}
                        </>
                      ) : '—'}
                    </td>
                    <td className="num text-right">
                      <div>
                        {idx.percentile250 != null
                          ? (idx.trendWindowLabel === '3年' ? `3年 ${fmtPct(idx.percentile250)}` : fmtPct(idx.percentile250))
                          : '—'}
                      </div>
                      {idx.ma120Deviation != null && (
                        <small className={idx.ma120Deviation >= 0 ? 'text-up' : 'text-down'}>
                          {fmtPct(idx.ma120Deviation, { sign: true })}
                        </small>
                      )}
                    </td>
                    <td>
                      <span
                        className={cx(
                          'thermo-light-dot',
                          idx.trafficLight === 'GREEN' && 'is-green',
                          idx.trafficLight === 'YELLOW' && 'is-yellow',
                          idx.trafficLight === 'RED' && 'is-red',
                        )}
                      >
                        {idx.trafficLabel}
                      </span>
                    </td>
                    <td>
                      {idx.matchedHoldings.length === 0 ? (
                        <span className="thermo-updated-at">未持有</span>
                      ) : (
                        <div className="thermo-matrix-holdings" style={{ marginTop: 0 }}>
                          {idx.matchedHoldings.slice(0, 2).map((h) => (
                            <Link key={h.assetId} href={`/positions/${h.assetId}`} className="thermo-holding-chip">
                              <span>{h.name}</span>
                              <b className="num">{fmtCNY(h.valueCny)}</b>
                            </Link>
                          ))}
                          {idx.matchedHoldings.length > 2 && (
                            <span className="thermo-updated-at">+{idx.matchedHoldings.length - 2} 项</span>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 第 4 层（Phase 2）：现金弹药分配试算器 × 自定义纪律规则 */}
      <div className="thermo-tools-grid">
        {/* 现金弹药分配试算器 */}
        <section className="section-panel" aria-labelledby="thermo-sim-title">
          <header>
            <h2 id="thermo-sim-title">现金弹药分配试算器</h2>
            <span className="num">可用现金 {fmtCNY(matrix.cashTotalCny)}</span>
          </header>
          <div className="thermo-sim-controls">
            <label htmlFor="thermo-deploy-input" className="thermo-updated-at">本次拟部署金额（元）</label>
            <input
              id="thermo-deploy-input"
              type="number"
              min={0}
              step={1000}
              className="thermo-sim-input num"
              value={deployInput}
              onChange={(e) => setDeployInput(e.target.value)}
            />
            <button type="button" className="thermo-preset-pill num" onClick={() => setDeployInput('10000')}>¥1万</button>
            <button type="button" className="thermo-preset-pill num" onClick={() => setDeployInput('50000')}>¥5万</button>
            {matrix.cashTotalCny > 0 && (
              <>
                <button
                  type="button"
                  className="thermo-preset-pill num"
                  onClick={() => setDeployInput(String(Math.round(matrix.cashTotalCny * 0.2)))}
                >
                  20% 现金
                </button>
                <button
                  type="button"
                  className="thermo-preset-pill num"
                  onClick={() => setDeployInput(String(Math.round(matrix.cashTotalCny * 0.5)))}
                >
                  50% 现金
                </button>
              </>
            )}
          </div>

          {cashPlan.items.length === 0 ? (
            <Empty>请输入大于 0 的拟部署金额以查看参考分配方案。</Empty>
          ) : (
            <>
              <div className="thermo-sim-list">
                {cashPlan.items.map((item) => (
                  <div key={item.bucket} className="thermo-sim-row">
                    <div className="thermo-sim-row-head">
                      <span>
                        <strong>{item.label}</strong>
                        {item.marketTemperature != null && (
                          <small className="num" style={{ marginLeft: 6 }}>{item.marketTemperature.toFixed(1)}°</small>
                        )}
                      </span>
                      <span className="num">
                        <strong>{fmtCNY(item.amountCny)}</strong>
                        {item.sharePct > 0 && <small style={{ marginLeft: 6 }}>({fmtPct(item.sharePct)})</small>}
                      </span>
                    </div>
                    <div className="thermo-cnn-bar" aria-hidden="true">
                      <i
                        style={{
                          width: `${Math.round(item.sharePct * 100)}%`,
                          background: item.amountCny > 0 ? tempColor(item.marketTemperature) : 'transparent',
                        }}
                      />
                    </div>
                    <small>{item.reason}</small>
                  </div>
                ))}
              </div>
              <div className="thermo-sim-summary num">
                <span>本次建议部署：<b>{fmtCNY(cashPlan.allocatedCny)}</b></span>
                <span>保留观望现金：<b>{fmtCNY(cashPlan.reservedCashCny)}</b></span>
              </div>
            </>
          )}
        </section>

        {/* 自定义「温度 → 仓位 / 定投倍数」纪律规则 */}
        <section className="section-panel" aria-labelledby="thermo-rules-title">
          <header>
            <h2 id="thermo-rules-title">自定义温度纪律规则</h2>
            <span className="thermo-updated-at">修改后实时联动全页建议与试算</span>
          </header>
          <table className="thermo-rules-table">
            <thead>
              <tr>
                <th>温度档位</th>
                <th>区间范围</th>
                <th>定投倍数</th>
                <th>权益仓位上限</th>
              </tr>
            </thead>
            <tbody>
              {tierRows.map((row) => (
                <tr key={row.idx}>
                  <td><Tag tone={row.tone}>{row.label}</Tag></td>
                  <td className="num">{row.range}</td>
                  <td>
                    <input
                      type="number"
                      step={0.1}
                      min={0}
                      max={5}
                      aria-label={`${row.label}定投倍数`}
                      className="thermo-rule-num num"
                      value={rules.dcaMultipliers[row.idx]}
                      onChange={(e) => updateMultiplier(row.idx, e.target.value)}
                    />
                    <span className="thermo-updated-at" style={{ marginLeft: 4 }}>x</span>
                  </td>
                  <td>
                    <input
                      type="number"
                      step={5}
                      min={0}
                      max={100}
                      aria-label={`${row.label}权益仓位上限`}
                      className="thermo-rule-num num"
                      value={rules.equityTargets[row.idx]}
                      onChange={(e) => updateEquityTarget(row.idx, e.target.value)}
                    />
                    <span className="thermo-updated-at" style={{ marginLeft: 4 }}>%</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="thermo-rules-footer">
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="thermo-save-btn"
                disabled={savingRules}
                onClick={handleSaveRules}
              >
                {savingRules ? '保存中…' : '保存纪律规则'}
              </button>
              <button
                type="button"
                className="thermo-preset-pill"
                onClick={() => {
                  setRules(DEFAULT_DISCIPLINE_RULES)
                  setRulesNotice('已恢复默认规则（点击保存即可持久化）')
                }}
              >
                恢复默认
              </button>
            </div>
            {rulesNotice && <span className="thermo-updated-at">{rulesNotice}</span>}
          </div>
        </section>
      </div>

      {/* 第 5 层（Phase 2）：近 1 年情绪走势 + 你的真实买卖打点 */}
      <section className="section-panel" aria-labelledby="thermo-history-title">
        <header>
          <div className="flywheel-head-left">
            <h2 id="thermo-history-title">近 1 年恐慌情绪走势 × 我的买卖打点</h2>
            <Tag tone="dim">检验是否在恐慌区逆向买入</Tag>
          </div>
          <div className="overview-curve-tabs" role="group" aria-label="历史情绪指标切换">
            <button type="button" aria-pressed={chartSeries === 'VXN'} onClick={() => setChartSeries('VXN')}>
              纳指 VXN
            </button>
            <button type="button" aria-pressed={chartSeries === 'VIX'} onClick={() => setChartSeries('VIX')}>
              标普 VIX
            </button>
            <button type="button" aria-pressed={chartSeries === 'CNN'} onClick={() => setChartSeries('CNN')}>
              CNN 恐贪
            </button>
          </div>
        </header>

        {chartPoints.length === 0 ? (
          <Empty>当前指标暂无足够历史走势数据。</Empty>
        ) : (
          <>
            <div className="thermo-chart-wrap">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={chartPoints} margin={{ top: 10, right: 16, left: 0, bottom: 4 }}>
                  <defs>
                    <linearGradient id="thermo-area-fill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.28} />
                      <stop offset="95%" stopColor="#3b82f6" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--color-line)" vertical={false} />
                  <XAxis
                    dataKey="date"
                    tick={{ fontSize: 11, fill: 'var(--color-ink-faint)' }}
                    tickFormatter={(v: string) => v.slice(5)}
                    minTickGap={32}
                  />
                  <YAxis
                    tick={{ fontSize: 11, fill: 'var(--color-ink-faint)' }}
                    domain={chartSeries === 'CNN' ? [0, 100] : ['auto', 'auto']}
                    width={38}
                  />
                  <Tooltip
                    content={({ active, payload }) => {
                      if (!active || !payload?.length) return null
                      const p = payload[0].payload as (typeof chartPoints)[number]
                      return (
                        <div
                          style={{
                            padding: '8px 10px',
                            border: '1px solid var(--color-line)',
                            borderRadius: 6,
                            background: 'var(--color-panel)',
                            fontSize: 12,
                          }}
                        >
                          <div className="num" style={{ fontWeight: 600, marginBottom: 4 }}>{fmtDate(p.date)}</div>
                          <div className="num">
                            {chartSeries === 'CNN' ? 'CNN 恐贪' : chartSeries === 'VXN' ? '纳指 VXN' : '标普 VIX'}：
                            <b>{p.value != null ? p.value.toFixed(1) : '—'}</b>
                          </div>
                          {p.buyAmountCny > 0 && (
                            <div className="num text-down">当日买入：{fmtCNY(p.buyAmountCny)}</div>
                          )}
                          {p.sellAmountCny > 0 && (
                            <div className="num text-up">当日卖出：{fmtCNY(p.sellAmountCny)}</div>
                          )}
                          {p.tradeSummary && (
                            <div style={{ color: 'var(--color-ink-faint)', marginTop: 2 }}>{p.tradeSummary}</div>
                          )}
                        </div>
                      )
                    }}
                  />
                  {chartSeries === 'VXN' && (
                    <>
                      <ReferenceLine y={35} stroke="#2563eb" strokeDasharray="4 4" label={{ value: '35 极度恐慌', position: 'insideTopRight', fill: '#2563eb', fontSize: 11 }} />
                      <ReferenceLine y={25} stroke="#16a34a" strokeDasharray="3 3" />
                    </>
                  )}
                  {chartSeries === 'VIX' && (
                    <>
                      <ReferenceLine y={30} stroke="#2563eb" strokeDasharray="4 4" label={{ value: '30 极度恐慌', position: 'insideTopRight', fill: '#2563eb', fontSize: 11 }} />
                      <ReferenceLine y={20} stroke="#16a34a" strokeDasharray="3 3" />
                    </>
                  )}
                  {chartSeries === 'CNN' && (
                    <>
                      <ReferenceLine y={25} stroke="#2563eb" strokeDasharray="4 4" label={{ value: '25 极度恐慌', position: 'insideBottomRight', fill: '#2563eb', fontSize: 11 }} />
                      <ReferenceLine y={75} stroke="#dc2626" strokeDasharray="4 4" label={{ value: '75 极度贪婪', position: 'insideTopRight', fill: '#dc2626', fontSize: 11 }} />
                    </>
                  )}
                  <Area
                    type="monotone"
                    dataKey="value"
                    stroke="#3b82f6"
                    strokeWidth={1.8}
                    fill="url(#thermo-area-fill)"
                    dot={false}
                    isAnimationActive={false}
                  />
                  <Scatter dataKey="buyDot" fill="#16a34a" isAnimationActive={false} />
                  <Scatter dataKey="sellDot" fill="#dc2626" isAnimationActive={false} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
            <div className="thermo-chart-legend">
              <span><i style={{ background: '#3b82f6' }} />情绪/波动率曲线</span>
              <span><i style={{ background: '#16a34a' }} />你的买入日</span>
              <span><i style={{ background: '#dc2626' }} />你的卖出日</span>
              <span>VXN/VIX 越高越恐慌；CNN 越低越恐慌。</span>
            </div>
          </>
        )}
      </section>

      {/* 第 6 层：持仓单标的冷热明细表 */}
      <section className="section-panel" aria-labelledby="thermo-holdings-title">
        <header>
          <div className="flywheel-head-left">
            <h2 id="thermo-holdings-title">持仓单标的冷热明细</h2>
            <Tag tone="dim">{portfolioThermometer.items.length} 只有效标的</Tag>
            {portfolioThermometer.missingCount > 0 && (
              <span className="thermo-updated-at">另有 {portfolioThermometer.missingCount} 只历史收盘不足 20 日</span>
            )}
          </div>
          <div className="overview-curve-tabs" role="group" aria-label="持仓温度排序">
            <button type="button" aria-pressed={holdingSort === 'temp-asc'} onClick={() => setHoldingSort('temp-asc')}>
              最冷优先（加仓机会）
            </button>
            <button type="button" aria-pressed={holdingSort === 'temp-desc'} onClick={() => setHoldingSort('temp-desc')}>
              最热优先（止盈预警）
            </button>
            <button type="button" aria-pressed={holdingSort === 'weight'} onClick={() => setHoldingSort('weight')}>
              按仓位
            </button>
          </div>
        </header>

        {sortedHoldings.length === 0 ? (
          <Empty>当前持仓历史收盘不足 20 日，刷新行情后生成。</Empty>
        ) : (
          <div className="overview-holdings-scroll">
            <table className="overview-holdings-table">
              <thead>
                <tr>
                  <th>持仓标的</th>
                  <th>所属市场</th>
                  <th className="text-right">仓位占比</th>
                  <th className="text-right">未实现盈亏</th>
                  <th className="text-right">当前温度</th>
                  <th className="text-right">1年分位</th>
                  <th className="text-right">偏离120日线</th>
                  <th>操作纪律参考</th>
                  <th className="text-right">快捷操作</th>
                </tr>
              </thead>
              <tbody>
                {sortedHoldings.map((item) => (
                  <tr key={item.assetId}>
                    <td>
                      <Link href={`/positions/${item.assetId}`} className="overview-holding-link">
                        <span>{item.name}</span>
                        <small className="num">{item.symbol}</small>
                      </Link>
                    </td>
                    <td><Tag tone="dim">{BUCKET_SHORT[item.marketBucket]}</Tag></td>
                    <td className="num text-right">{fmtPct(item.weight)}</td>
                    <td className={cx('num text-right', item.unrealizedCny >= 0 ? 'text-up' : 'text-down')}>
                      <div>{fmtCNY(item.unrealizedCny, { sign: true })}</div>
                      {item.unrealizedPct != null && <small>{fmtPct(item.unrealizedPct, { sign: true })}</small>}
                    </td>
                    <td className="num text-right">
                      <span className="thermometer-cell-bar">
                        <b>{item.temperature.toFixed(1)}°</b>
                        <i className="weight-bar-track" aria-hidden="true">
                          <b className={cx('is-zone', `zone-${item.zone.toLowerCase()}`)} style={{ width: `${Math.round(item.temperature)}%` }} />
                        </i>
                      </span>
                    </td>
                    <td className="num text-right">{fmtPct(item.percentile250)}</td>
                    <td className={cx('num text-right', (item.maDeviation ?? 0) >= 0 ? 'text-up' : 'text-down')}>
                      {item.maDeviation != null ? fmtPct(item.maDeviation, { sign: true }) : '—'}
                    </td>
                    <td><Tag tone={zoneTone(item.zone)}>{item.actionLabel}</Tag></td>
                    <td className="text-right">
                      {canWrite ? (
                        <Link href="/transactions#new-entry" className="thermo-action-link">
                          记一笔 →
                        </Link>
                      ) : (
                        <Link href={`/positions/${item.assetId}`} className="thermo-action-link">
                          详情 →
                        </Link>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
