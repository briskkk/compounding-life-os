'use server'

import { revalidatePath } from 'next/cache'
import { prisma } from '../db'
import { scopedDb, type FamilyCtx } from '../scoped'
import { rebuildSnapshots } from '../snapshots'
import {
  persistFundHistory,
  persistHistory,
  purgeMisroutedFundBars,
  type PersistHistoryResult,
} from '../market/persist'
import { backfillHistoricalFx, fxRates, persistDailyFx, purgeWeekendRateBars } from '../market/fx'
import type { LedgerTx } from '../engine/ledger'
import type { AssetInfo } from '../engine/types'
import { scanSplitEvents } from '../services/split-discovery'
import { activeAssetIdsFromLedger, buildMarketRefreshPlan, type RefreshSlot } from '../market/refresh-plan'
import { audit, fail, requireWrite, type ActionResult } from './shared'

// ---------- 行情 ----------

export interface MarketRefreshSummary {
  mode: 'CURRENT' | 'FULL'
  symbols: number
  snapshots: number
  results: PersistHistoryResult[]
  timings: {
    splitScanMs: number
    historyMs: number
    fxMs: number
    snapshotsMs: number
    totalMs: number
  }
}

function refreshLedgerRows(rows: Array<{
  id: string
  accountId: string
  assetId: string
  type: LedgerTx['type']
  quantity: unknown
  price: unknown
  amount: unknown
  fee: unknown
  occurredAt: Date
  navDate: Date | null
  settlementDate: Date | null
  navSource: string | null
  internal: boolean
  voidedAt: Date | null
  settleOfId: string | null
  asset: { cls: AssetInfo['cls']; currency: string }
}>): LedgerTx[] {
  return rows.map((tx) => ({
    id: tx.id,
    accountId: tx.accountId,
    assetId: tx.assetId,
    type: tx.type,
    quantity: tx.quantity == null ? null : Number(tx.quantity),
    price: tx.price == null ? null : Number(tx.price),
    amount: Number(tx.amount),
    fee: Number(tx.fee),
    occurredAt: tx.occurredAt,
    navDate: tx.navDate,
    settlementDate: tx.settlementDate,
    navSource: tx.navSource,
    internal: tx.internal,
    voidedAt: tx.voidedAt,
    settleOfId: tx.settleOfId,
    assetClass: tx.asset.cls,
    currency: tx.asset.currency,
  }))
}

async function runPriceRefresh(ctx: FamilyCtx, mode: 'CURRENT' | 'FULL'): Promise<{
  summary: MarketRefreshSummary
  warning?: string
}> {
  const startedAt = Date.now()
  const timings = { splitScanMs: 0, historyMs: 0, fxMs: 0, snapshotsMs: 0, totalMs: 0 }
  const splitScan = { events: [] as unknown[], errors: [] as string[] }
  if (mode === 'FULL') {
    const phaseAt = Date.now()
    const scanned = await scanSplitEvents(prisma, ctx)
    splitScan.events = scanned.events
    splitScan.errors = scanned.errors
    timings.splitScanMs = Date.now() - phaseAt
  }

  const db = scopedDb(prisma, ctx)
  const [assetRows, transactionRows] = await Promise.all([
    db.asset.findMany(),
    db.transaction.findMany({ include: { asset: true }, orderBy: { occurredAt: 'asc' } }),
  ])
  const assets: AssetInfo[] = assetRows.map((asset) => ({
    id: asset.id,
    symbol: asset.symbol,
    name: asset.name,
    cls: asset.cls,
    manual: asset.manual,
    currency: asset.currency,
  }))
  const ledgerTxs = refreshLedgerRows(transactionRows)
  const slot: RefreshSlot = mode === 'FULL' ? 'full' : 'manual'
  const plan = buildMarketRefreshPlan(assets, activeAssetIdsFromLedger(ledgerTxs), slot)
  const from = ledgerTxs[0]?.occurredAt ?? new Date(Date.now() - 800 * 86400000)
  const to = new Date()

  const purged = mode === 'FULL'
    ? await prisma.priceBar.deleteMany({ where: { source: 'SIMULATED' } })
    : { count: 0 }
  const purgedMisrouted = await purgeMisroutedFundBars(prisma, plan.marketSymbols)
  const historyAt = Date.now()
  // 基金源与交易所源相互独立，各自内部仍串行，最多只有两个公开请求并发。
  const [fundResults, marketResults] = await Promise.all([
    persistFundHistory(prisma, plan.fundSymbols, from, to),
    persistHistory(prisma, plan.marketSymbols, from, to, { route: 'EXCHANGE' }),
  ])
  const results = [...fundResults, ...marketResults]
  timings.historyMs = Date.now() - historyAt

  const fxAt = Date.now()
  const weekendFx = plan.hasForeignCurrency
    ? await purgeWeekendRateBars(prisma)
    : { purged: 0, earliestChanged: null }
  let fxBackfilled = 0
  let fxBackfillWarning: string | undefined
  if (mode === 'FULL' && plan.hasForeignCurrency) {
    try {
      fxBackfilled = await backfillHistoricalFx(prisma, from)
    } catch (error) {
      fxBackfillWarning = `历史汇率回填失败：${error instanceof Error ? error.message : String(error)}`
    }
  }
  const fxWritten = plan.hasForeignCurrency ? await persistDailyFx(prisma, await fxRates(prisma)) : 0
  timings.fxMs = Date.now() - fxAt

  const snapshotsAt = Date.now()
  const changedFrom = [
    ...results.map((result) => result.changedFrom ? new Date(result.changedFrom) : null),
    weekendFx.earliestChanged,
  ]
    .filter((date): date is Date => date != null && Number.isFinite(date.getTime()))
    .sort((a, b) => a.getTime() - b.getTime())[0]
  const today = new Date(Math.floor(Date.now() / 86400000) * 86400000)
  const snapshots = mode === 'FULL'
    ? await rebuildSnapshots(prisma, ctx.familyId)
    : await rebuildSnapshots(prisma, ctx.familyId, { affectedSince: changedFrom ?? today })
  timings.snapshotsMs = Date.now() - snapshotsAt
  timings.totalMs = Date.now() - startedAt

  const failed = results.filter((result) => result.status === 'FAILED')
  await audit(
    ctx,
    'REFRESH',
    'PriceBar',
    null,
    `${mode === 'FULL' ? '完整维护' : '当前持仓'} ${plan.fundSymbols.length + plan.marketSymbols.length} 个标的；`
      + `清理模拟K线 ${purged.count} 条、误路由场内净值 ${purgedMisrouted} 条；汇率回填 ${fxBackfilled} 条，当日 ${fxWritten} 条${weekendFx.purged > 0 ? `，清理周末汇率 ${weekendFx.purged} 条` : ''}；`
      + `耗时 ${timings.totalMs}ms（拆分 ${timings.splitScanMs} / 行情 ${timings.historyMs} / 汇率 ${timings.fxMs} / 快照 ${timings.snapshotsMs}）；`
      + results.map((result) => `${result.symbol}:${result.status}:${result.count}@${result.source}`).join(' '),
  )
  for (const path of ['/', '/watch', '/positions', '/review', '/health', '/health/market']) revalidatePath(path)
  const warnings = [
    splitScan.events.length ? '发现拆分公告线索，请到公司行动页核对' : undefined,
    splitScan.errors.length ? `拆分检查有 ${splitScan.errors.length} 个标的失败，请到公司行动页查看` : undefined,
    fxBackfillWarning,
    failed.length > 0
      ? `${failed.length} 个标的历史行情刷新失败：${failed.map((item) => item.symbol).join('、')}`
      : undefined,
  ].filter((item): item is string => item != null)
  return {
    summary: {
      mode,
      symbols: plan.fundSymbols.length + plan.marketSymbols.length,
      snapshots,
      results,
      timings,
    },
    warning: warnings.join('；') || undefined,
  }
}

/** 日常人工兜底：只刷新当前持仓和基准，并增量重建受影响快照。 */
export async function refreshCurrentPrices(): Promise<ActionResult<MarketRefreshSummary>> {
  try {
    const ctx = await requireWrite()
    const result = await runPriceRefresh(ctx, 'CURRENT')
    return { ok: true, data: result.summary, warning: result.warning }
  } catch (e) {
    return fail(e)
  }
}

/** 数据修复：补齐全部历史、检查拆分、补历史汇率并全量重建快照。 */
export async function refreshPrices(): Promise<ActionResult<MarketRefreshSummary>> {
  try {
    const ctx = await requireWrite()
    const result = await runPriceRefresh(ctx, 'FULL')
    return { ok: true, data: result.summary, warning: result.warning }
  } catch (e) {
    return fail(e)
  }
}

/** 安全重建派生快照：只重放流水与行情，不改变任何流水。 */
export async function rebuildDerivedSnapshots(): Promise<ActionResult<{ days: number }>> {
  try {
    const ctx = await requireWrite()
    const days = await rebuildSnapshots(prisma, ctx.familyId)
    await audit(ctx, 'REBUILD', 'Snapshot', null, `按当前账本与行情重建 ${days} 天派生快照`)
    for (const path of ['/', '/watch', '/accounts', '/review', '/health']) revalidatePath(path)
    return { ok: true, data: { days } }
  } catch (e) {
    return fail(e)
  }
}
