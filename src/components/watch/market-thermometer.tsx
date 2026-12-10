'use client'

import Link from 'next/link'
import { useState } from 'react'
import { cx, fmtPct } from '@/lib/format'
import type { PortfolioThermometerResult, TemperatureZone } from '@/lib/engine/market-thermometer'
import { Empty, Tag } from '@/components/ui/ui'

function zoneTone(zone: TemperatureZone | null): 'info' | 'down' | 'dim' | 'amber' | 'up' {
  switch (zone) {
    case 'FREEZING': return 'info'
    case 'COOL': return 'down'
    case 'WARM': return 'amber'
    case 'OVERHEATED': return 'up'
    default: return 'dim'
  }
}

export function MarketThermometer({ data }: { data: PortfolioThermometerResult }) {
  const [sortBy, setSortBy] = useState<'weight' | 'temp-desc' | 'temp-asc'>('weight')

  const sorted = [...data.items].sort((a, b) => {
    if (sortBy === 'temp-desc') return b.temperature - a.temperature
    if (sortBy === 'temp-asc') return a.temperature - b.temperature
    return b.weight - a.weight
  })

  return (
    <section className="section-panel thermometer-panel" aria-labelledby="thermometer-title">
      <header>
        <div className="flywheel-head-left">
          <h2 id="thermometer-title">持仓市场温度计</h2>
          {data.weightedTemperature != null ? (
            <Tag tone={zoneTone(data.zone)}>
              组合加权温度 {data.weightedTemperature.toFixed(1)}° · {data.zoneLabel}
            </Tag>
          ) : (
            <Tag tone="dim">样本不足</Tag>
          )}
        </div>
        <div className="overview-curve-tabs" role="group" aria-label="温度排序">
          <button type="button" aria-pressed={sortBy === 'weight'} onClick={() => setSortBy('weight')}>按仓位</button>
          <button type="button" aria-pressed={sortBy === 'temp-desc'} onClick={() => setSortBy('temp-desc')}>最热优先</button>
          <button type="button" aria-pressed={sortBy === 'temp-asc'} onClick={() => setSortBy('temp-asc')}>最冷优先</button>
        </div>
      </header>

      {data.weightedTemperature == null ? (
        <Empty>当前持仓可用历史收盘价不足 20 日，刷新行情后自动生成温度。</Empty>
      ) : (
        <div className="thermometer-body">
          {/* 综合温度刻度尺 */}
          <div className="thermometer-gauge-wrap">
            <div className="thermometer-scale-labels num">
              <span>0° 冰点</span>
              <span>20° 偏冷</span>
              <span>50° 常温</span>
              <span>80° 偏热</span>
              <span>100° 过热</span>
            </div>
            <div className="thermometer-gauge-bar" role="meter" aria-label="组合加权市场温度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={data.weightedTemperature}>
              <i className="thermometer-pointer" style={{ left: `${Math.min(98, Math.max(2, data.weightedTemperature))}%` }} />
            </div>
            <div className="thermometer-meta num">
              <span>有效样本覆盖 {fmtPct(data.coverageWeight)} 非现金市值（{data.items.length} 只标的）</span>
              {data.missingCount > 0 && <span>另有 {data.missingCount} 只历史样本不足 20 日未计入</span>}
            </div>
          </div>

          {/* 持仓单标的温度明细 */}
          <div className="overview-holdings-scroll">
            <table className="overview-holdings-table">
              <thead>
                <tr>
                  <th>持仓标的</th>
                  <th className="text-right">仓位占比</th>
                  <th className="text-right">当前温度</th>
                  <th className="text-right">1年价格分位</th>
                  <th className="text-right">偏离120日均线</th>
                  <th className="text-right">区间状态</th>
                </tr>
              </thead>
              <tbody>
                {sorted.map((item) => (
                  <tr key={item.assetId}>
                    <td>
                      <Link href={`/positions/${item.assetId}`} className="overview-holding-link">
                        <span>{item.name}</span>
                        <small className="num">{item.symbol}</small>
                      </Link>
                    </td>
                    <td className="num text-right">{fmtPct(item.weight)}</td>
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
                    <td className="text-right"><Tag tone={zoneTone(item.zone)}>{item.zoneLabel}</Tag></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  )
}
