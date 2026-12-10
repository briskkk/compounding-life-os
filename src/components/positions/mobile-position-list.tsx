import Link from 'next/link'
import type { PositionTableRow } from '@/lib/engine/position-table'
import type { HoldingSort } from '@/lib/engine/holding-sort'
import { cx, fmtCNYExact, fmtPct, fmtPrice, fmtQty } from '@/lib/format'
import { isInvestableAsset } from '@/lib/asset-classification'
import { strategyName } from '@/lib/engine/strategy-allocation'
import { PositionSortHeader } from './position-sort-header'
import { PositionSourceTag } from '@/components/ui/valuation-source'

export function MobilePositionList({ rows, sort, accountNames, accountsByAsset, strategyByAsset, marketSources }: {
  rows: PositionTableRow[]
  sort: HoldingSort
  accountNames: Map<string, string>
  accountsByAsset: Map<string, Set<string>>
  strategyByAsset: ReadonlyMap<string, string>
  marketSources: Map<string, string | undefined>
}) {
  return (
    <div className="mobile-holdings" aria-label="手机持仓明细">
      <div className="mobile-holding-sort" role="group" aria-label="持仓排序">
        <PositionSortHeader label="市值" sortKey="value" sort={sort} />
        <PositionSortHeader label="盈亏" sortKey="unrealizedPnl" sort={sort} />
        <PositionSortHeader label="名称" sortKey="name" sort={sort} />
      </div>
      <ul className="mobile-holding-list">
        {rows.map(({ position: p, weight }) => (
          <li key={p.assetId} className="mobile-holding-item">
            <div className="mobile-holding-heading">
              <Link href={`/positions/${p.assetId}`}>{p.asset.name}</Link>
              <small className="num">{p.asset.symbol} · {strategyName(strategyByAsset.get(p.assetId))}</small>
            </div>
            <dl className="mobile-holding-metrics">
              <div><dt>市值</dt><dd className="num">{fmtCNYExact(p.value)}</dd></div>
              <div><dt>未实现盈亏</dt><dd className={cx('num', p.unrealized >= 0 ? 'text-up' : 'text-down')}>{fmtCNYExact(p.unrealized, { sign: true })}</dd></div>
            </dl>
            <div className="mobile-holding-meta">
              <span>权重 <b className="num">{fmtPct(weight)}</b></span>
              <span className={p.unrealized >= 0 ? 'text-up' : 'text-down'}>{fmtPct(p.unrealizedPct, { sign: true })}</span>
              {!isInvestableAsset(p.asset) && <span>低流动性</span>}
            </div>
            <details className="mobile-holding-details">
              <summary>持仓与估值明细</summary>
              <dl>
                <div><dt>成本（人民币）</dt><dd className="num">{fmtCNYExact(p.costCny)}</dd></div>
                <div><dt>账户</dt><dd>{[...(accountsByAsset.get(p.assetId) ?? [])].map((id) => accountNames.get(id) ?? '—').join('、') || '—'}</dd></div>
                <div><dt>数量</dt><dd className="num">{fmtQty(p.quantity)}{p.quantity - p.availableQty > 1e-8 && <small>{fmtQty(p.quantity - p.availableQty)} 确认中</small>}</dd></div>
                <div><dt>现价（{p.asset.currency}）</dt><dd className="num">{p.price == null ? '—' : fmtPrice(p.price)}</dd></div>
                <div><dt>估值来源</dt><dd><PositionSourceTag priceSource={p.priceSource} marketSource={marketSources.get(p.asset.symbol)} showProvider /></dd></div>
                {p.priceSource === 'MANUAL' && p.lastValuationAt && <div><dt>估值日期</dt><dd className="num">{p.lastValuationAt.toISOString().slice(0, 10)}</dd></div>}
              </dl>
            </details>
          </li>
        ))}
      </ul>
    </div>
  )
}
