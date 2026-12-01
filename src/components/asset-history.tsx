'use client'

import { useMemo, useState, type FormEvent } from 'react'
import type { AssetPerformancePoint } from '@/lib/engine/asset-performance'
import {
  assetHistoryDetailDefaultRange,
  performanceBetween,
  performancePresetRange,
  type PerformanceCurvePoint,
  type PerformancePreset,
} from '@/lib/engine/period-performance'
import { cx, fmtCNY, fmtMoney, fmtQty, toneOf } from '@/lib/format'
import { btnCls, btnGhostCls, inputCls } from './fields'
import { PortfolioReturnChart } from './charts'
import { TableScroll } from './table-scroll'

const PRESETS: { value: PerformancePreset; label: string }[] = [
  { value: 'LAST_30_DAYS', label: '近30日' },
  { value: 'THIS_WEEK', label: '本周' },
  { value: 'THIS_MONTH', label: '本月' },
  { value: 'THIS_YEAR', label: '本年' },
  { value: 'ALL', label: '全部' },
]

const DETAIL_PAGE_SIZE = 30
type DateRange = { startDate: string; endDate: string }

function signedPct(value: number): string {
  return `${value > 0 ? '+' : ''}${(value * 100).toFixed(2)}%`
}

function assetValuationStatusText(point: Pick<PerformanceCurvePoint, 'valuationStatus'>): string {
  if (point.valuationStatus === 'SETTLED') return '已结算'
  if (point.valuationStatus === 'PARTIAL') return '部分估值'
  if (point.valuationStatus === 'CLOSED') return '休市'
  if (point.valuationStatus === 'NO_UPDATE') return '无新估值'
  if (point.valuationStatus === 'FLOW_ONLY') return '仅资金流'
  if (point.valuationStatus === 'LIVE') return '实时估算'
  return '历史口径'
}

function assetValuationStatusTitle(point: PerformanceCurvePoint): string {
  const gap = point.valuationGaps?.[0]
  if (gap?.reason === 'MARKET_CLOSED') return `休市，沿用 ${gap.valuationDate ?? '最近估值'}`
  if (gap) return gap.valuationDate ? `暂沿用 ${gap.valuationDate}` : '缺少官方估值'
  return assetValuationStatusText(point)
}

export function AssetHistory({
  assetName,
  currency,
  series,
  today,
  longTerm = false,
}: {
  assetName: string
  currency: string
  series: AssetPerformancePoint[]
  today: string
  longTerm?: boolean
}) {
  const earliestDate = series[1]?.date ?? '' // 第一个点是首笔流水前的计算基准。
  const latestDate = series.at(-1)?.date ?? ''
  const [preset, setPreset] = useState(PRESETS[0])
  const [draft, setDraft] = useState<DateRange | null>(null)
  const [customRange, setCustomRange] = useState<DateRange | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [page, setPage] = useState(1)

  const presetRange = preset.value === 'LAST_30_DAYS'
    ? assetHistoryDetailDefaultRange(earliestDate, latestDate, today)
    : performancePresetRange(preset.value, new Date(`${today}T12:00:00+08:00`), earliestDate)
  const range = customRange
    ? { label: '自定义', ...customRange }
    : { ...presetRange, label: preset.label }
  const startDate = earliestDate && range.startDate < earliestDate ? earliestDate : range.startDate
  const performance = useMemo(
    () => performanceBetween(series, earliestDate ? startDate : '', range.endDate, range.label),
    [earliestDate, startDate, range.endDate, range.label, series],
  )
  const snapshotByDate = useMemo(() => new Map(series.map((point) => [point.date, point])), [series])
  const pageCount = Math.ceil(Math.max(0, performance.curve.length - 1) / DETAIL_PAGE_SIZE)
  const currentPage = Math.max(1, Math.min(page, pageCount))
  const pageEnd = performance.curve.length - (currentPage - 1) * DETAIL_PAGE_SIZE
  const rows = performance.curve.slice(Math.max(1, pageEnd - DETAIL_PAGE_SIZE), pageEnd).reverse()

  function applyCustomRange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draft?.startDate || !draft.endDate) {
      setError('请选择开始日期和结束日期。')
      return
    }
    if (draft.startDate > draft.endDate) {
      setError('开始日期不能晚于结束日期，请调整后重试。')
      return
    }
    if (draft.endDate < earliestDate || draft.startDate > latestDate) {
      setError('该区间没有资产记录，请调整日期。')
      return
    }
    setCustomRange(draft)
    setPage(1)
    setError(null)
  }

  const amount = performance.amount
  const pct = performance.pct
  const hasHistory = performance.endDate != null
  const endPoint = performance.curve.at(-1)
  const unsettledRows = performance.curve.slice(1).filter((point) => point.valuationStatus === 'PARTIAL' || point.valuationStatus === 'NO_UPDATE')
  const hasReturnObservations = performance.curve.some((point) => point.dailyPct != null)

  return (
    <section id="asset-history" className="portfolio-history asset-history sm:scroll-mt-20" aria-labelledby="asset-history-title">
      <header className="portfolio-history-header">
        <div>
          <h2 id="asset-history-title">资产历史收益</h2>
          <p>
            按流水回放 {assetName} 的每日持仓，以历史净值或价格计算收益。
            {longTerm && ' 仅作该长期资产独立观察，不计入组合持仓和组合收益。'}
          </p>
        </div>
        {hasHistory && (
          <div className="portfolio-history-period num" aria-live="polite">
            {performance.startDate} — {performance.endDate}
          </div>
        )}
      </header>

      <div className="history-range-controls" role="group" aria-label={`${assetName}收益查询周期`}>
        {PRESETS.map((item) => (
          <button
            key={item.value}
            type="button"
            aria-pressed={!customRange && preset.value === item.value}
            className="history-range-button"
            onClick={() => {
              setPreset(item)
              setCustomRange(null)
              setDraft(null)
              setError(null)
              setPage(1)
            }}
          >
            {item.label}
          </button>
        ))}
        <button
          type="button"
          aria-expanded={draft != null}
          aria-pressed={customRange != null}
          disabled={!earliestDate}
          className="history-range-button"
          onClick={() => {
            setDraft(draft ? null : {
              startDate,
              endDate: range.endDate > latestDate ? latestDate : range.endDate,
            })
            setError(null)
          }}
        >
          自定义
        </button>
      </div>

      {draft && (
        <form className="history-date-form" onSubmit={applyCustomRange} noValidate>
          <label>
            <span>开始日期</span>
            <input
              type="date"
              required
              min={earliestDate}
              max={latestDate}
              value={draft.startDate}
              className={inputCls}
              onChange={(event) => setDraft({ ...draft, startDate: event.target.value })}
            />
          </label>
          <label>
            <span>结束日期</span>
            <input
              type="date"
              required
              min={earliestDate}
              max={latestDate}
              value={draft.endDate}
              className={inputCls}
              onChange={(event) => setDraft({ ...draft, endDate: event.target.value })}
            />
          </label>
          <button type="submit" className={btnCls}>查询</button>
          {error && <p className="history-date-error" role="alert">{error}</p>}
        </form>
      )}

      {hasHistory ? (
        <>
          <div className="history-metrics" aria-label={`${assetName}${performance.label}收益摘要`}>
            <div>
              <span>收益金额</span>
              <strong className={cx('num', amount == null ? 'text-ink-faint' : amount >= 0 ? 'text-up' : 'text-down')}>
                {amount == null ? '—' : fmtCNY(amount, { sign: true })}
              </strong>
            </div>
            <div>
              <span>时间加权收益率</span>
              <strong className={cx('num', pct == null ? 'text-ink-faint' : pct >= 0 ? 'text-up' : 'text-down')}>
                {pct == null ? '—' : signedPct(pct)}
              </strong>
              {performance.twrStatus === 'INVALID_CAPITAL' && <small>区间内缺少可链接的收益率</small>}
            </div>
            <div>
              <span>期间净资金流</span>
              <strong className="num">{performance.netFlow == null ? '—' : fmtCNY(performance.netFlow, { sign: true })}</strong>
            </div>
            <div>
              <span>期初市值</span>
              <strong className="num">{performance.baseNetWorth == null ? '—' : fmtCNY(performance.baseNetWorth)}</strong>
            </div>
            <div>
              <span>期末市值</span>
              <strong className="num">{performance.endNetWorth == null ? '—' : fmtCNY(performance.endNetWorth)}</strong>
            </div>
            <div>
              <span>期末估值状态</span>
              <strong>{endPoint ? assetValuationStatusText(endPoint) : '—'}</strong>
            </div>
          </div>

          {unsettledRows.length > 0 && (
            <p className="history-valuation-warning" role="status">
              当前区间有 {unsettledRows.length} 个日期尚无新估值；收益会在官方价格或净值补齐后归入其实际估值日。
            </p>
          )}

          {hasReturnObservations ? (
            <div className="history-chart-surface">
              <div className="history-chart-legend">
                <span className="history-legend-item">
                  <i className="history-legend-rate" aria-hidden="true" />
                  累计时间加权收益率（左轴）
                </span>
                <span className="history-legend-item">
                  <i className="history-legend-amount" aria-hidden="true" />
                  累计收益金额（右轴）
                </span>
              </div>
              <div
                role="img"
                aria-label={`${assetName} 从 ${performance.startDate} 至 ${performance.endDate}，累计收益率 ${pct == null ? '无法计算' : signedPct(pct)}，收益金额 ${amount == null ? '无法计算' : fmtCNY(amount, { sign: true })}`}
              >
                <PortfolioReturnChart data={performance.curve} height={200} />
              </div>
            </div>
          ) : (
            <p className="history-chart-empty">
              {amount == null ? '该区间暂无可计算的收益。' : '该区间暂无可计算的收益率。'}
            </p>
          )}

          {rows.length > 0 && (
            <section className="history-details asset-history-details" aria-labelledby="asset-return-details-title">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2">
                <h3 id="asset-return-details-title" className="text-base font-medium text-ink">收益明细</h3>
                {pageCount > 1 && (
                  <div className="flex items-center gap-2" role="group" aria-label="收益明细分页">
                    <button type="button" className={btnGhostCls} disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>上一页</button>
                    <span className="num whitespace-nowrap" aria-live="polite">第 {currentPage} / {pageCount} 页</span>
                    <button type="button" className={btnGhostCls} disabled={currentPage === pageCount} onClick={() => setPage(currentPage + 1)}>下一页</button>
                  </div>
                )}
              </div>
              <TableScroll label="逐日收益表">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">收益日期</th>
                      <th scope="col">净值 / 价格<small>估值日期</small></th>
                      <th scope="col">日收益（¥）<small>日收益率</small></th>
                      <th scope="col">当日持仓</th>
                      <th scope="col">当日市值（¥）</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((point) => {
                      const snapshot = snapshotByDate.get(point.date)
                      const valuationDate = point.latestValuationDate
                      const tone = toneOf(point.dailyAmount)
                      return (
                        <tr key={point.date}>
                          <td>
                            <time className="num" dateTime={point.date}>{point.date}</time>
                            <div>
                              <span
                                className={`valuation-status valuation-status-${(point.valuationStatus ?? 'LEGACY').toLowerCase()}`}
                                title={assetValuationStatusTitle(point)}
                              >
                                {assetValuationStatusText(point)}
                              </span>
                            </div>
                          </td>
                          <td className="num">
                            {snapshot?.nav == null || !valuationDate ? '—' : fmtMoney(snapshot.nav, currency)}
                            {valuationDate && <small><time dateTime={valuationDate}>{valuationDate}</time></small>}
                          </td>
                          <td className="num">
                            <strong className={cx('font-medium', tone === 'up' && 'text-up', tone === 'down' && 'text-down')}>
                              {point.dailyAmount == null ? '—' : fmtCNY(point.dailyAmount, { sign: tone === 'up' })}
                            </strong>
                            {point.dailyPct != null && <small>{signedPct(point.dailyPct)}</small>}
                          </td>
                          <td className="num">{snapshot ? fmtQty(snapshot.quantity) : '—'}</td>
                          <td className="num">{snapshot ? fmtCNY(snapshot.netWorth) : '—'}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </TableScroll>
            </section>
          )}

          <p className="history-method-note">
            收益按市场交易日或官方净值日归属，已扣除买卖及转入转出等资金流。休市、无新估值和仅资金流日的收益记为“—”。
          </p>
        </>
      ) : (
        <div className="history-empty">该资产历史数据不足；录入流水并取得历史净值或价格后即可计算。</div>
      )}
    </section>
  )
}
