'use client'

import Link from 'next/link'
import { useEffect, useMemo, useState } from 'react'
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
import { cx, fmtCNY, fmtNum } from '@/lib/format'
import { Bar, Empty, Tag } from '@/components/ui/ui'
import { TerminalIcon } from '@/components/ui/terminal-icon'
import {
  DEFAULT_QDII_CONFIG,
  DEFAULT_QDII_SYMBOL_SET,
  QDII_GROUP_LABEL,
  buildQdiiIndexSummaries,
  computeOverseasExposure,
  computeQdiiEtfRows,
  detectQdiiSwitchOpportunities,
  normalizeQdiiConfig,
  simulateQdiiDeployment,
  type QdiiHistoricalPremiumResult,
  type QdiiHoldingInput,
  type QdiiIndexGroup,
  type QdiiOffExchangeQuotaItem,
  type QdiiPremiumConfig,
  type QdiiPremiumRawSnapshot,
  type QdiiPremiumZone,
} from '@/lib/engine/qdii-premium'

interface QdiiPremiumWorkspaceProps {
  initialRaw: QdiiPremiumRawSnapshot
  holdings: QdiiHoldingInput[]
  initialConfig: QdiiPremiumConfig
  usMarketTemperature: number | null
  canWrite: boolean
}

function zoneTagTone(zone: QdiiPremiumZone): 'info' | 'accent' | 'amber' | 'danger' | 'violet' | 'dim' {
  switch (zone) {
    case 'DISCOUNT': return 'info'
    case 'FAIR': return 'accent'
    case 'CAUTION':
    case 'HIGH': return 'amber'
    case 'DANGER': return 'danger'
    case 'SUSPENDED': return 'violet'
    default: return 'dim'
  }
}

function premiumTextClass(zone: QdiiPremiumZone): string {
  switch (zone) {
    case 'DISCOUNT': return 'is-info'
    case 'FAIR': return 'is-accent'
    case 'CAUTION':
    case 'HIGH': return 'is-amber'
    case 'DANGER': return 'is-danger'
    default: return ''
  }
}

function fmtTurnoverWan(wan: number | null): string {
  if (wan == null || !Number.isFinite(wan)) return '—'
  if (wan >= 10_000) return `${(wan / 10_000).toFixed(2)} 亿`
  return `${Math.round(wan)} 万`
}

function fmtSignedPct(rate: number | null, digits = 2): string {
  if (rate == null || !Number.isFinite(rate)) return '—'
  const sign = rate > 0 ? '+' : ''
  return `${sign}${(rate * 100).toFixed(digits)}%`
}

function fmtPlainPct(rate: number | null, digits = 2): string {
  if (rate == null || !Number.isFinite(rate)) return '—'
  return `${(rate * 100).toFixed(digits)}%`
}

export function QdiiPremiumWorkspace({
  initialRaw,
  holdings,
  initialConfig,
  usMarketTemperature,
  canWrite,
}: QdiiPremiumWorkspaceProps) {
  const [raw, setRaw] = useState<QdiiPremiumRawSnapshot>(initialRaw)
  const [config, setConfig] = useState<QdiiPremiumConfig>(initialConfig)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshMsg, setRefreshMsg] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveNotice, setSaveNotice] = useState<string | null>(null)

  // 表格筛选状态
  const [groupFilter, setGroupFilter] = useState<'ALL' | QdiiIndexGroup>('ALL')
  const [onlyLiquid, setOnlyLiquid] = useState(false)
  const [onlyHeld, setOnlyHeld] = useState(false)

  // 自定义关注 ETF 输入
  const [customCode, setCustomCode] = useState('')
  const [customGroup, setCustomGroup] = useState<QdiiIndexGroup>('CUSTOM')
  const [customMsg, setCustomMsg] = useState<string | null>(null)

  // 场外限额新增输入
  const [newQuotaName, setNewQuotaName] = useState('')
  const [newQuotaGroup, setNewQuotaGroup] = useState<'NDX' | 'SP500'>('NDX')
  const [newQuotaLimit, setNewQuotaLimit] = useState('1000')

  const rows = useMemo(() => computeQdiiEtfRows(raw, holdings, config), [raw, holdings, config])
  const summaries = useMemo(
    () => buildQdiiIndexSummaries(rows, raw, config, usMarketTemperature),
    [rows, raw, config, usMarketTemperature],
  )
  const switchOpportunities = useMemo(
    () => detectQdiiSwitchOpportunities(rows, summaries, config),
    [rows, summaries, config],
  )
  const exposure = useMemo(() => computeOverseasExposure(holdings, config), [holdings, config])

  // 默认选中的历史溢价率标的：优先已持有的海外 ETF，其次纳指最低溢价
  const defaultHistorySymbol = useMemo(() => {
    const heldRow = rows.find((r) => r.held)
    if (heldRow) return heldRow.symbol
    return summaries[0]?.bestLiquid?.symbol ?? rows[0]?.symbol ?? '513100'
  }, [rows, summaries])

  const [selectedSymbol, setSelectedSymbol] = useState<string>(defaultHistorySymbol)
  const [historyMap, setHistoryMap] = useState<Record<string, QdiiHistoricalPremiumResult>>({})
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState<string | null>(null)

  const selectedRow = useMemo(
    () => rows.find((r) => r.symbol === selectedSymbol) ?? rows[0] ?? null,
    [rows, selectedSymbol],
  )

  useEffect(() => {
    const sym = selectedRow?.symbol
    if (!sym || historyMap[sym]) return
    let alive = true
    setHistoryLoading(true)
    setHistoryError(null)
    const params = new URLSearchParams({ symbol: sym })
    if (selectedRow.effectivePremiumRate != null) {
      params.set('current', String(selectedRow.effectivePremiumRate))
    }
    if (selectedRow.indexGroup === 'CUSTOM') {
      params.set('tz', 'same')
    }
    fetch(`/api/thermometer/qdii/history?${params.toString()}`, { cache: 'no-store' })
      .then((res) => res.json())
      .then((json: { ok?: boolean; data?: QdiiHistoricalPremiumResult; error?: string }) => {
        if (!alive) return
        if (json.ok && json.data) {
          setHistoryMap((prev) => ({ ...prev, [sym]: json.data! }))
        } else {
          setHistoryError(json.error ?? '历史溢价暂不可用')
        }
      })
      .catch(() => {
        if (alive) setHistoryError('历史溢价请求失败')
      })
      .finally(() => {
        if (alive) setHistoryLoading(false)
      })
    return () => {
      alive = false
    }
  }, [selectedRow?.symbol, selectedRow?.indexGroup, selectedRow?.effectivePremiumRate, historyMap])

  const activeHistory = selectedRow ? historyMap[selectedRow.symbol] ?? null : null

  // 场内溢价 vs 场外限额试算状态
  const [deployScope, setDeployScope] = useState<'ALL' | 'NDX' | 'SP500'>('ALL')
  const defaultDeploy = useMemo(() => {
    if (exposure.gapCny > 0) return exposure.gapCny
    if (exposure.cashTotalCny > 0) return Math.round(exposure.cashTotalCny * 0.5)
    return 50_000
  }, [exposure.gapCny, exposure.cashTotalCny])
  const [deployInput, setDeployInput] = useState<string>(String(defaultDeploy))
  const deployAmount = useMemo(() => {
    const n = Number(deployInput)
    return Number.isFinite(n) && n >= 0 ? n : 0
  }, [deployInput])

  const comparison = useMemo(
    () => simulateQdiiDeployment(deployAmount, deployScope, summaries, config),
    [deployAmount, deployScope, summaries, config],
  )

  const filteredRows = useMemo(() => {
    return rows.filter((r) => {
      if (groupFilter !== 'ALL' && r.indexGroup !== groupFilter) return false
      if (onlyLiquid && !r.liquid) return false
      if (onlyHeld && !r.held) return false
      return true
    })
  }, [rows, groupFilter, onlyLiquid, onlyHeld])

  const hasCustomRows = useMemo(() => rows.some((r) => r.indexGroup === 'CUSTOM' || !r.isDefault), [rows])

  async function persistConfig(next: QdiiPremiumConfig, noticeText = '已保存配置') {
    const normalized = normalizeQdiiConfig(next)
    setConfig(normalized)
    if (!canWrite) return normalized
    setSaving(true)
    setSaveNotice(null)
    try {
      const res = await fetch('/api/account/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ qdiiPremium: normalized }),
      })
      const json = (await res.json()) as { ok?: boolean; error?: string }
      if (!res.ok || !json.ok) throw new Error(json.error ?? '保存失败')
      setSaveNotice(noticeText)
    } catch (err) {
      setSaveNotice(err instanceof Error ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
    return normalized
  }

  async function refreshQuotes(extraCodes?: string[]) {
    setRefreshing(true)
    setRefreshMsg(null)
    try {
      const params = new URLSearchParams({ refresh: '1' })
      if (extraCodes && extraCodes.length > 0) params.set('codes', extraCodes.join(','))
      const res = await fetch(`/api/thermometer/qdii?${params.toString()}`, { cache: 'no-store' })
      const json = (await res.json()) as { ok?: boolean; data?: QdiiPremiumRawSnapshot; error?: string }
      if (!res.ok || !json.ok || !json.data) throw new Error(json.error ?? '刷新失败')
      setRaw(json.data)
      setRefreshMsg('实时溢价已更新')
    } catch (err) {
      setRefreshMsg(err instanceof Error ? err.message : '刷新失败')
    } finally {
      setRefreshing(false)
    }
  }

  async function handleAddCustom(e: React.FormEvent) {
    e.preventDefault()
    const code = customCode.trim()
    setCustomMsg(null)
    if (!/^\d{6}$/.test(code)) {
      setCustomMsg('请输入 6 位场内 ETF 代码')
      return
    }
    if (DEFAULT_QDII_SYMBOL_SET.has(code) || config.customWatchlist.some((c) => c.symbol === code)) {
      setCustomMsg('该代码已在监控列表中')
      return
    }
    const nextWatchlist = [...config.customWatchlist, { symbol: code, group: customGroup }]
    const nextConfig = { ...config, customWatchlist: nextWatchlist }
    setCustomCode('')
    await persistConfig(nextConfig, `已添加 ${code}`)
    await refreshQuotes(nextWatchlist.map((c) => c.symbol))
  }

  async function handleRemoveCustom(symbol: string) {
    const nextWatchlist = config.customWatchlist.filter((c) => c.symbol !== symbol)
    const nextConfig = { ...config, customWatchlist: nextWatchlist }
    await persistConfig(nextConfig, `已移除 ${symbol}`)
    setRaw((prev) => ({ ...prev, etfs: prev.etfs.filter((e) => e.symbol !== symbol) }))
  }

  function handleAddQuota() {
    const name = newQuotaName.trim()
    const limit = Number(newQuotaLimit)
    if (!name || !Number.isFinite(limit) || limit < 0) return
    const item: QdiiOffExchangeQuotaItem = {
      id: `q-${Date.now()}`,
      name,
      indexGroup: newQuotaGroup,
      dailyLimitCny: Math.round(limit),
      enabled: true,
    }
    setNewQuotaName('')
    setNewQuotaLimit('1000')
    void persistConfig({ ...config, offExchangeQuotas: [...config.offExchangeQuotas, item] }, '已更新限额清单')
  }

  function handleToggleQuota(id: string) {
    const next = config.offExchangeQuotas.map((q) => (q.id === id ? { ...q, enabled: !q.enabled } : q))
    void persistConfig({ ...config, offExchangeQuotas: next }, '已更新限额清单')
  }

  function handleChangeQuotaLimit(id: string, value: number) {
    const safe = Number.isFinite(value) && value >= 0 ? value : 0
    setConfig((prev) => ({
      ...prev,
      offExchangeQuotas: prev.offExchangeQuotas.map((q) => (q.id === id ? { ...q, dailyLimitCny: safe } : q)),
    }))
  }

  function handleRemoveQuota(id: string) {
    const next = config.offExchangeQuotas.filter((q) => q.id !== id)
    void persistConfig({ ...config, offExchangeQuotas: next }, '已移除限额项')
  }

  const fetchedLabel = useMemo(() => {
    const d = new Date(raw.fetchedAt)
    if (!Number.isFinite(d.getTime())) return '刚刚'
    const hh = String(d.getHours()).padStart(2, '0')
    const mm = String(d.getMinutes()).padStart(2, '0')
    const ss = String(d.getSeconds()).padStart(2, '0')
    return `${hh}:${mm}:${ss}`
  }, [raw.fetchedAt])

  const historyChartData = useMemo(() => {
    if (!activeHistory) return []
    return activeHistory.points.map((pt) => ({
      ...pt,
      buyDot: pt.buyAmountCny > 0 ? pt.premiumPct : null,
      sellDot: pt.sellAmountCny > 0 ? pt.premiumPct : null,
    }))
  }, [activeHistory])

  return (
    <div className="qdii-page">
      {/* 顶栏 */}
      <header className="qdii-header">
        <div className="qdii-header-title">
          <h1>海外宽基 QDII 溢价监控</h1>
          <div className="qdii-header-meta num">
            <span>快照 {fetchedLabel}</span>
            {raw.simulated && <Tag tone="amber">模拟行情</Tag>}
            <span>
              纳指期货 {fmtSignedPct(raw.futures.nq.changePct)} · 标普期货 {fmtSignedPct(raw.futures.es.changePct)}
            </span>
            {usMarketTemperature != null && <span>美股温度 {usMarketTemperature.toFixed(1)}°</span>}
            {refreshMsg && <span>· {refreshMsg}</span>}
          </div>
        </div>
        <div className="qdii-header-actions">
          <Link href="/thermometer" className="qdii-btn-ghost">
            <TerminalIcon name="thermometer" />
            <span>返回温度计</span>
          </Link>
          <button
            type="button"
            className="qdii-btn-primary"
            disabled={refreshing}
            onClick={() => void refreshQuotes(config.customWatchlist.map((c) => c.symbol))}
          >
            {refreshing ? '刷新中…' : '刷新实时溢价'}
          </button>
        </div>
      </header>

      {/* 同指数高溢价持仓换仓提醒 */}
      {switchOpportunities.length > 0 && (
        <section className="qdii-switch-banner" aria-label="同指数低溢价换仓提示">
          <div className="qdii-switch-head">
            <strong>发现 {switchOpportunities.length} 项同指数溢价轮动价差</strong>
            <span className="qdii-sub-note">触发阈值 ≥ {config.switchSpreadMinPct.toFixed(1)}%（未扣双边交易费）</span>
          </div>
          <div className="qdii-switch-list">
            {switchOpportunities.map((op) => (
              <div key={`${op.heldSymbol}-${op.targetSymbol}`} className="qdii-switch-row">
                <div className="qdii-switch-main num">
                  <Tag tone="amber">{op.groupLabel}</Tag>
                  <span>
                    已持 <b>{op.heldSymbol}</b> {op.heldName}（{fmtSignedPct(op.heldPremiumRate)}）
                  </span>
                  <span>→</span>
                  <span>
                    更低溢价 <b>{op.targetSymbol}</b> {op.targetName}（{fmtSignedPct(op.targetPremiumRate)}）
                  </span>
                </div>
                <div className="qdii-switch-metrics num">
                  <span>价差 <b>{fmtPlainPct(op.spreadRate, 2)}</b></span>
                  <span>理论价差约 <b>{fmtCNY(op.estimatedSpreadGainCny)}</b></span>
                  <Link href={`/positions/${op.heldAssetId}`} className="qdii-btn-ghost">查看持仓</Link>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 顶部三栏概览卡片：纳指100 / 标普500 / 海外宽基目标缺口 */}
      <section className="qdii-summary-grid" aria-label="海外宽基溢价概览">
        {summaries.map((sum) => (
          <article
            key={sum.group}
            className={cx(
              'qdii-summary-card',
              sum.bestZone === 'DANGER' && 'is-danger',
              (sum.bestZone === 'FAIR' || sum.bestZone === 'DISCOUNT') && 'is-fair',
            )}
          >
            <div className="qdii-card-head">
              <div>
                <h2>{sum.label} 最低溢价</h2>
                <small className="num">
                  {sum.bestLiquid
                    ? `${sum.bestLiquid.symbol} ${sum.bestLiquid.name}`
                    : '暂无有效溢价数据'}
                  {sum.futuresApplied ? ' · 含期货修正' : ' · 交易所 IOPV 口径'}
                </small>
              </div>
              <Tag tone={zoneTagTone(sum.bestZone)}>{sum.bestZoneLabel}</Tag>
            </div>
            <div className="qdii-hero-row num">
              <strong className={cx('qdii-hero-value', premiumTextClass(sum.bestZone))}>
                {fmtSignedPct(sum.bestLiquid?.effectivePremiumRate ?? null)}
              </strong>
              <span className="qdii-hero-sub">
                成交 {fmtTurnoverWan(sum.bestLiquid?.turnoverWan ?? null)}
              </span>
            </div>
            <div className="qdii-kv-grid num">
              <div>
                <span>同指数溢价区间</span>
                <b>
                  {sum.minPremiumRate != null && sum.maxPremiumRate != null
                    ? `${fmtSignedPct(sum.minPremiumRate)} ~ ${fmtSignedPct(sum.maxPremiumRate)}`
                    : '—'}
                </b>
              </div>
              <div>
                <span>同指数最大价差</span>
                <b>{sum.spreadRate != null ? fmtPlainPct(sum.spreadRate, 2) : '—'}</b>
              </div>
              <div>
                <span>达标高流动标的</span>
                <b>{sum.liquidCount} / {sum.totalCount} 只</b>
              </div>
              <div>
                <span>实时期指参考</span>
                <b>{fmtSignedPct(sum.futures.changePct)}</b>
              </div>
            </div>
            <p className="qdii-verdict">{sum.combinedVerdict}</p>
          </article>
        ))}

        {/* 第三张卡片：海外宽基目标仓位进度 */}
        <article className="qdii-summary-card">
          <div className="qdii-card-head">
            <div>
              <h2>海外宽基仓位缺口</h2>
              <small className="num">目标占比 {config.targetOverseasPct.toFixed(0)}% · 纳指/标普合计</small>
            </div>
            <Tag tone={exposure.gapCny > 0 ? 'info' : 'accent'}>
              {exposure.gapCny > 0 ? '待补仓' : '已达标'}
            </Tag>
          </div>
          <div className="qdii-hero-row num">
            <strong className="qdii-hero-value">{exposure.currentOverseasPct.toFixed(1)}%</strong>
            <span className="qdii-hero-sub">
              缺口 {fmtCNY(exposure.gapCny)}
            </span>
          </div>
          <Bar ratio={config.targetOverseasPct > 0 ? exposure.currentOverseasPct / config.targetOverseasPct : 0} />
          <div className="qdii-kv-grid num">
            <div>
              <span>场内海外 ETF</span>
              <b>{fmtCNY(exposure.onExchangeQdiiCny)}</b>
            </div>
            <div>
              <span>场外 QDII 基金</span>
              <b>{fmtCNY(exposure.offExchangeQdiiCny)}</b>
            </div>
            <div>
              <span>美股直接持仓</span>
              <b>{fmtCNY(exposure.directUsCny)}</b>
            </div>
            <div>
              <span>可用现金弹药</span>
              <b>{fmtCNY(exposure.cashTotalCny)}</b>
            </div>
          </div>
          <p className="qdii-verdict num">
            海外合计 {fmtCNY(exposure.totalOverseasCny)} / 目标 {fmtCNY(exposure.targetOverseasCny)}
          </p>
        </article>
      </section>

      {/* 核心比价表格 */}
      <section className="section-panel" aria-label="海外宽基 ETF 实时溢价对比">
        <header>
          <div>
            <h2>海外宽基 ETF 实时溢价对比</h2>
          </div>
          <span className="qdii-sub-note">默认按实时溢价升序 · 点「走势」看 1 年分位</span>
        </header>

        <div className="qdii-toolbar">
          <div className="qdii-pills" role="group" aria-label="溢价列表筛选">
            {(['ALL', 'NDX', 'SP500'] as const).map((g) => (
              <button
                key={g}
                type="button"
                aria-pressed={groupFilter === g}
                className={cx('qdii-pill', groupFilter === g && 'is-active')}
                onClick={() => setGroupFilter(g)}
              >
                {g === 'ALL' ? `全部 (${rows.length})` : `${QDII_GROUP_LABEL[g]} (${rows.filter((r) => r.indexGroup === g).length})`}
              </button>
            ))}
            {hasCustomRows && (
              <button
                type="button"
                aria-pressed={groupFilter === 'CUSTOM'}
                className={cx('qdii-pill', groupFilter === 'CUSTOM' && 'is-active')}
                onClick={() => setGroupFilter('CUSTOM')}
              >
                自定义关注
              </button>
            )}
            <button
              type="button"
              aria-pressed={onlyLiquid}
              className={cx('qdii-pill', onlyLiquid && 'is-active')}
              onClick={() => setOnlyLiquid((v) => !v)}
            >
              成交 ≥ {fmtTurnoverWan(config.minTurnoverWan)}
            </button>
            <button
              type="button"
              aria-pressed={onlyHeld}
              className={cx('qdii-pill', onlyHeld && 'is-active')}
              onClick={() => setOnlyHeld((v) => !v)}
            >
              仅看已持有
            </button>
          </div>

          {canWrite && (
            <form className="qdii-add-form" onSubmit={handleAddCustom} aria-label="添加自定义关注 ETF">
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                className="qdii-input is-code num"
                placeholder="6位代码如513520"
                aria-label="自定义 ETF 代码"
                value={customCode}
                onChange={(e) => setCustomCode(e.target.value)}
              />
              <select
                className="qdii-input"
                aria-label="自定义代码所属分组"
                value={customGroup}
                onChange={(e) => setCustomGroup(e.target.value as QdiiIndexGroup)}
              >
                <option value="CUSTOM">自动/其他</option>
                <option value="NDX">纳指 100</option>
                <option value="SP500">标普 500</option>
              </select>
              <button type="submit" className="qdii-btn-ghost" disabled={saving}>+ 关注</button>
              {customMsg && <span className="qdii-sub-note">{customMsg}</span>}
            </form>
          )}
        </div>

        {filteredRows.length === 0 ? (
          <Empty>当前筛选下无匹配标的</Empty>
        ) : (
          <div className="qdii-table-wrap">
            <table className="qdii-table">
              <thead>
                <tr>
                  <th>ETF 标的</th>
                  <th>现价 / 涨跌</th>
                  <th title="优先在交易所 IOPV 基础上叠加美股期指盘中纯增量变动；休市或期指不可用时回落 IOPV 溢价率">实时估溢价</th>
                  <th title="交易所发布的 IOPV 折溢价率（反映前夜美股收盘与汇率）">IOPV 溢价</th>
                  <th>相对最优</th>
                  <th>成交额 / 规模</th>
                  <th>官方净值</th>
                  <th>纪律灯</th>
                  <th>历史分位</th>
                </tr>
              </thead>
              <tbody>
                {filteredRows.map((row) => {
                  const isSelected = selectedRow?.symbol === row.symbol
                  const isBest = row.spreadVsBestLiquid != null && Math.abs(row.spreadVsBestLiquid) < 1e-6 && row.liquid
                  return (
                    <tr key={row.symbol} className={cx(isSelected && 'is-selected')}>
                      <td>
                        <div className="qdii-symbol-cell">
                          <div className="qdii-symbol-top">
                            <span className="qdii-symbol-name">{row.name}</span>
                            <span className="qdii-symbol-code num">{row.symbol}</span>
                          </div>
                          <div className="qdii-inline-tags">
                            <span className="qdii-mini-badge">{QDII_GROUP_LABEL[row.indexGroup]}</span>
                            {isBest && <span className="qdii-mini-badge is-best">同指最优</span>}
                            {row.held && <span className="qdii-mini-badge is-held">已持有</span>}
                            {!row.liquid && !row.suspended && row.effectivePremiumRate != null && (
                              <span className="qdii-mini-badge">低流动</span>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="num">
                        <div>{row.price != null ? fmtNum(row.price, 3) : '—'}</div>
                        <div className={cx('qdii-sub-note', row.changePct != null && (row.changePct > 0 ? 'text-up' : row.changePct < 0 ? 'text-down' : ''))}>
                          {fmtSignedPct(row.changePct)}
                        </div>
                      </td>
                      <td className="num">
                        <div className="qdii-premium-cell">
                          <span className={cx('qdii-premium-main', premiumTextClass(row.zone))}>
                            {fmtSignedPct(row.effectivePremiumRate)}
                          </span>
                          <span className="qdii-sub-note">
                            {row.futuresApplied
                              ? `含期指 ${fmtSignedPct(row.futuresChangePct)}`
                              : '同 IOPV'}
                          </span>
                        </div>
                      </td>
                      <td className="num">
                        <div>{fmtSignedPct(row.iopvPremiumRate)}</div>
                        <div className="qdii-sub-note">
                          估 {row.iopv != null ? fmtNum(row.iopv, 4) : '—'}
                        </div>
                      </td>
                      <td className="num">
                        {row.spreadVsBestLiquid == null
                          ? '—'
                          : Math.abs(row.spreadVsBestLiquid) < 1e-6
                            ? <span className="text-accent">最优基准</span>
                            : <span>+{fmtPlainPct(row.spreadVsBestLiquid, 2)}</span>}
                      </td>
                      <td className="num">
                        <div>{fmtTurnoverWan(row.turnoverWan)}</div>
                        <div className="qdii-sub-note">
                          {row.marketCapYi != null ? `规模 ${row.marketCapYi.toFixed(1)} 亿` : '—'}
                        </div>
                      </td>
                      <td className="num">
                        <div>{row.latestNav != null ? fmtNum(row.latestNav, 4) : '—'}</div>
                        {row.held && <div className="qdii-sub-note">持仓 {fmtCNY(row.heldValueCny)}</div>}
                      </td>
                      <td>
                        <Tag tone={zoneTagTone(row.zone)}>{row.zoneLabel}</Tag>
                      </td>
                      <td>
                        <button
                          type="button"
                          className={cx('qdii-row-btn', isSelected && 'is-active')}
                          onClick={() => setSelectedSymbol(row.symbol)}
                        >
                          {isSelected ? '查看中' : '走势'}
                        </button>
                        {!row.isDefault && canWrite && (
                          <button
                            type="button"
                            className="qdii-remove-btn"
                            title="从自定义关注移除"
                            aria-label={`移除 ${row.symbol}`}
                            onClick={() => void handleRemoveCustom(row.symbol)}
                          >
                            ×
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 近 1 年历史溢价率曲线与个人买卖打点 */}
      <section className="section-panel" aria-label="近 1 年历史溢价走势与买卖打点">
        <header>
          <div>
            <h2>
              近 1 年历史溢价走势 · {selectedRow ? `${selectedRow.symbol} ${selectedRow.name}` : '—'}
            </h2>
          </div>
          <span className="qdii-sub-note">
            {activeHistory?.stats.alignmentNote ?? '不复权收盘价 ÷ 美股前夜官方净值(T-1)'}
          </span>
        </header>

        <div className="qdii-history-stats num">
          <div className="qdii-stat-box">
            <span>当前历史分位</span>
            <strong>
              {activeHistory?.stats.currentPercentile != null
                ? fmtPlainPct(activeHistory.stats.currentPercentile, 1)
                : '—'}
            </strong>
          </div>
          <div className="qdii-stat-box">
            <span>近 1 年中位数</span>
            <strong>{fmtSignedPct(activeHistory?.stats.medianRate ?? null)}</strong>
          </div>
          <div className="qdii-stat-box">
            <span>常态区间 (P25–P75)</span>
            <strong>
              {activeHistory?.stats.p25Rate != null && activeHistory?.stats.p75Rate != null
                ? `${fmtSignedPct(activeHistory.stats.p25Rate, 1)} ~ ${fmtSignedPct(activeHistory.stats.p75Rate, 1)}`
                : '—'}
            </strong>
          </div>
          <div className="qdii-stat-box">
            <span>近 1 年最低 / 最高</span>
            <strong>
              {activeHistory?.stats.minRate != null && activeHistory?.stats.maxRate != null
                ? `${fmtSignedPct(activeHistory.stats.minRate, 1)} / ${fmtSignedPct(activeHistory.stats.maxRate, 1)}`
                : '—'}
            </strong>
          </div>
          <div className="qdii-stat-box">
            <span>有效交易日样本</span>
            <strong>{activeHistory ? `${activeHistory.stats.sampleCount} 天` : '—'}</strong>
          </div>
        </div>

        {historyLoading && !activeHistory ? (
          <Empty>正在拉取历史净值与溢价曲线…</Empty>
        ) : historyError && !activeHistory ? (
          <Empty>{historyError}</Empty>
        ) : historyChartData.length === 0 ? (
          <Empty>暂无足够历史样本绘制曲线</Empty>
        ) : (
          <>
            <div className="qdii-chart-wrap">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={historyChartData} margin={{ top: 10, right: 16, left: 0, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--color-line)" vertical={false} />
                  <XAxis
                    dataKey="date"
                    tick={{ fontSize: 12, fill: 'var(--color-ink-faint)' }}
                    tickFormatter={(v: string) => v.slice(5)}
                    minTickGap={28}
                  />
                  <YAxis
                    tick={{ fontSize: 12, fill: 'var(--color-ink-faint)' }}
                    tickFormatter={(v: number) => `${v.toFixed(0)}%`}
                    width={46}
                  />
                  <Tooltip
                    contentStyle={{
                      background: 'var(--color-panel)',
                      border: '1px solid var(--color-line)',
                      borderRadius: 'var(--radius-md)',
                      fontSize: 12,
                    }}
                    formatter={(val, name) => {
                      const num = typeof val === 'number' ? val : Number(val)
                      if (!Number.isFinite(num)) return ['—', String(name)]
                      if (name === 'buyDot') return [`${num.toFixed(2)}%`, '当日买入溢价']
                      if (name === 'sellDot') return [`${num.toFixed(2)}%`, '当日卖出溢价']
                      return [`${num.toFixed(2)}%`, '收盘溢价率']
                    }}
                    labelFormatter={(label) => `交易日 ${String(label)}`}
                  />
                  <ReferenceLine y={0} stroke="var(--color-ink-faint)" strokeDasharray="3 3" />
                  <ReferenceLine y={config.buyMaxPct} stroke="var(--color-accent)" strokeDasharray="4 4" />
                  <ReferenceLine y={config.alertMinPct} stroke="var(--color-danger)" strokeDasharray="4 4" />
                  <Area
                    type="monotone"
                    dataKey="premiumPct"
                    stroke="var(--color-info)"
                    fill="var(--color-info)"
                    fillOpacity={0.14}
                    strokeWidth={1.8}
                    dot={false}
                    isAnimationActive={false}
                  />
                  <Scatter dataKey="buyDot" fill="var(--color-up)" isAnimationActive={false} />
                  <Scatter dataKey="sellDot" fill="var(--color-down)" isAnimationActive={false} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
            <div className="qdii-chart-legend">
              <div className="qdii-legend-items">
                <span><i style={{ background: 'var(--color-info)' }} />收盘溢价率</span>
                <span><i style={{ background: 'var(--color-accent)' }} />可买上限 {config.buyMaxPct}%</span>
                <span><i style={{ background: 'var(--color-danger)' }} />停买警戒 {config.alertMinPct}%</span>
                <span><i style={{ background: 'var(--color-up)' }} />买入打点</span>
                <span><i style={{ background: 'var(--color-down)' }} />卖出打点</span>
              </div>
              <span className="num">点击上方表格任意行的「走势」切换标的</span>
            </div>
          </>
        )}
      </section>

      {/* 双栏决策工具：场内溢价 vs 场外限额试算 + 纪律门槛设置 */}
      <div className="qdii-tools-grid">
        {/* 左栏：场内溢价 vs 场外限额建仓试算器 */}
        <section className="section-panel" aria-label="场内溢价与场外限额建仓试算器">
          <header>
            <div>
              <h2>场内溢价 vs 场外限额建仓试算</h2>
            </div>
            <div className="qdii-pills">
              {(['ALL', 'NDX', 'SP500'] as const).map((sc) => (
                <button
                  key={sc}
                  type="button"
                  aria-pressed={deployScope === sc}
                  className={cx('qdii-pill', deployScope === sc && 'is-active')}
                  onClick={() => setDeployScope(sc)}
                >
                  {sc === 'ALL' ? '综合配比' : QDII_GROUP_LABEL[sc]}
                </button>
              ))}
            </div>
          </header>

          <div className="qdii-toolbar">
            <label className="qdii-add-form">
              <span className="qdii-sub-note">计划投入（元）</span>
              <input
                type="number"
                min={0}
                step={1000}
                className="qdii-input is-num num"
                aria-label="计划投入金额"
                value={deployInput}
                onChange={(e) => setDeployInput(e.target.value)}
              />
            </label>
            <div className="qdii-pills">
              {exposure.gapCny > 0 && (
                <button type="button" className="qdii-pill" onClick={() => setDeployInput(String(exposure.gapCny))}>
                  按缺口 {fmtCNY(exposure.gapCny)}
                </button>
              )}
              {exposure.cashTotalCny > 0 && (
                <button type="button" className="qdii-pill" onClick={() => setDeployInput(String(Math.round(exposure.cashTotalCny)))}>
                  可用现金
                </button>
              )}
              <button type="button" className="qdii-pill" onClick={() => setDeployInput('50000')}>
                5 万试算
              </button>
            </div>
          </div>

          <div className="qdii-compare-cards num">
            <div className="qdii-compare-box">
              <h3>场外限额路径（零溢价）</h3>
              <strong className="qdii-compare-num">
                {comparison.offExchangeTradingDays != null
                  ? `约 ${comparison.offExchangeTradingDays} 交易日`
                  : '无限额可用'}
              </strong>
              <span className="qdii-compare-detail">
                日合计额度 {fmtCNY(comparison.offExchangeDailyLimitCny)}
                {comparison.offExchangeMonths != null ? ` · 约 ${comparison.offExchangeMonths} 个月` : ''}
              </span>
              <span className="qdii-compare-detail">
                首月（21 交易日）可买 {fmtCNY(comparison.offExchangeOneMonthCny)}
              </span>
            </div>

            <div className="qdii-compare-box">
              <h3>场内最优路径（即刻到位）</h3>
              <strong
                className={cx(
                  'qdii-compare-num',
                  comparison.onExchangePremiumCostCny != null && comparison.onExchangePremiumCostCny > 0 && 'text-danger',
                )}
              >
                {comparison.onExchangePremiumCostCny != null
                  ? `溢价成本 ${fmtCNY(comparison.onExchangePremiumCostCny)}`
                  : '—'}
              </strong>
              <span className="qdii-compare-detail">
                {comparison.onExchangeReferenceLabel}（{fmtSignedPct(comparison.onExchangePremiumRate)}）
              </span>
              <span className="qdii-compare-detail">
                实得底层净值 {comparison.onExchangeIntrinsicValueCny != null ? fmtCNY(comparison.onExchangeIntrinsicValueCny) : '—'}
                {comparison.hybridOneMonthSavedCny != null && comparison.hybridOneMonthSavedCny > 0
                  ? ` · 首月走场外省 ${fmtCNY(comparison.hybridOneMonthSavedCny)}`
                  : ''}
              </span>
            </div>
          </div>

          {/* 场外单日限额备忘清单 */}
          <div className="qdii-quota-list" aria-label="场外 QDII 日限额清单">
            <span className="qdii-sub-note">场外 QDII 单日限额备忘（勾选生效）</span>
            {config.offExchangeQuotas.map((q) => (
              <div key={q.id} className="qdii-quota-row">
                <input
                  type="checkbox"
                  checked={q.enabled}
                  disabled={!canWrite}
                  aria-label={`启用 ${q.name}`}
                  onChange={() => handleToggleQuota(q.id)}
                />
                <Tag tone="dim">{q.indexGroup === 'NDX' ? '纳指' : '标普'}</Tag>
                <span style={{ flex: '1 1 120px' }}>{q.name}</span>
                <input
                  type="number"
                  min={0}
                  step={100}
                  disabled={!canWrite}
                  className="qdii-input is-num num"
                  aria-label={`${q.name} 日限额`}
                  value={q.dailyLimitCny}
                  onChange={(e) => handleChangeQuotaLimit(q.id, Number(e.target.value))}
                  onBlur={() => void persistConfig(config, '已更新限额')}
                />
                <span className="qdii-sub-note">元/日</span>
                {canWrite && (
                  <button
                    type="button"
                    className="qdii-remove-btn"
                    aria-label={`删除 ${q.name}`}
                    onClick={() => handleRemoveQuota(q.id)}
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
            {canWrite && (
              <div className="qdii-add-form">
                <input
                  type="text"
                  className="qdii-input is-name"
                  placeholder="新增场外渠道名（如 广发纳指C）"
                  aria-label="新增场外渠道名称"
                  value={newQuotaName}
                  onChange={(e) => setNewQuotaName(e.target.value)}
                />
                <select
                  className="qdii-input"
                  aria-label="新增场外渠道指数"
                  value={newQuotaGroup}
                  onChange={(e) => setNewQuotaGroup(e.target.value as 'NDX' | 'SP500')}
                >
                  <option value="NDX">纳指 100</option>
                  <option value="SP500">标普 500</option>
                </select>
                <input
                  type="number"
                  min={0}
                  step={100}
                  className="qdii-input is-num num"
                  placeholder="日限额"
                  aria-label="新增场外渠道日限额"
                  value={newQuotaLimit}
                  onChange={(e) => setNewQuotaLimit(e.target.value)}
                />
                <button type="button" className="qdii-btn-ghost" onClick={handleAddQuota}>+ 添加</button>
              </div>
            )}
          </div>
        </section>

        {/* 右栏：自定义溢价纪律与目标仓位配置 */}
        <section className="section-panel" aria-label="溢价纪律与目标配置">
          <header>
            <div>
              <h2>溢价纪律与目标配置</h2>
            </div>
            {saveNotice && <span className="qdii-sub-note">{saveNotice}</span>}
          </header>

          <div className="qdii-rules-grid num">
            <label className="qdii-rule-field">
              <span>合理可买上限（%）</span>
              <input
                type="number"
                step={0.5}
                min={0}
                max={15}
                disabled={!canWrite}
                value={config.buyMaxPct}
                onChange={(e) => setConfig((p) => ({ ...p, buyMaxPct: Number(e.target.value) }))}
              />
            </label>
            <label className="qdii-rule-field">
              <span>偏高谨慎上限（%）</span>
              <input
                type="number"
                step={0.5}
                min={0.5}
                max={25}
                disabled={!canWrite}
                value={config.cautionMaxPct}
                onChange={(e) => setConfig((p) => ({ ...p, cautionMaxPct: Number(e.target.value) }))}
              />
            </label>
            <label className="qdii-rule-field">
              <span>停买警戒线（%）</span>
              <input
                type="number"
                step={0.5}
                min={1}
                max={40}
                disabled={!canWrite}
                value={config.alertMinPct}
                onChange={(e) => setConfig((p) => ({ ...p, alertMinPct: Number(e.target.value) }))}
              />
            </label>
            <label className="qdii-rule-field">
              <span>最低日成交额（万元）</span>
              <input
                type="number"
                step={1000}
                min={0}
                disabled={!canWrite}
                value={config.minTurnoverWan}
                onChange={(e) => setConfig((p) => ({ ...p, minTurnoverWan: Number(e.target.value) }))}
              />
            </label>
            <label className="qdii-rule-field">
              <span>换仓价差阈值（%）</span>
              <input
                type="number"
                step={0.5}
                min={0.2}
                max={20}
                disabled={!canWrite}
                value={config.switchSpreadMinPct}
                onChange={(e) => setConfig((p) => ({ ...p, switchSpreadMinPct: Number(e.target.value) }))}
              />
            </label>
            <label className="qdii-rule-field">
              <span>海外宽基目标仓位（%）</span>
              <input
                type="number"
                step={5}
                min={0}
                max={100}
                disabled={!canWrite}
                value={config.targetOverseasPct}
                onChange={(e) => setConfig((p) => ({ ...p, targetOverseasPct: Number(e.target.value) }))}
              />
            </label>
            <label className="qdii-rule-field">
              <span>海外内部纳指占比（%）</span>
              <input
                type="number"
                step={5}
                min={0}
                max={100}
                disabled={!canWrite}
                value={config.ndxShareOfOverseasPct}
                onChange={(e) => setConfig((p) => ({ ...p, ndxShareOfOverseasPct: Number(e.target.value) }))}
              />
            </label>
            <div className="qdii-rule-field">
              <span>海外内部标普占比</span>
              <input
                type="text"
                readOnly
                value={`${Math.max(0, 100 - config.ndxShareOfOverseasPct)}%`}
              />
            </div>
          </div>

          <div className="qdii-actions-bar">
            <span className="qdii-sub-note">仅作客观纪律提示，不自动生成交易</span>
            {canWrite && (
              <div className="qdii-header-actions">
                <button
                  type="button"
                  className="qdii-btn-ghost"
                  disabled={saving}
                  onClick={() =>
                    void persistConfig(
                      {
                        ...DEFAULT_QDII_CONFIG,
                        customWatchlist: config.customWatchlist,
                        offExchangeQuotas: config.offExchangeQuotas,
                      },
                      '已恢复默认阈值',
                    )
                  }
                >
                  恢复默认
                </button>
                <button
                  type="button"
                  className="qdii-btn-primary"
                  disabled={saving}
                  onClick={() => void persistConfig(config, '纪律规则已保存')}
                >
                  {saving ? '保存中…' : '保存规则'}
                </button>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  )
}
