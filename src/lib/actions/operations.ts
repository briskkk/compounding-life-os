'use server'

import { revalidatePath } from 'next/cache'
import { prisma } from '../db'
import { scopedDb } from '../scoped'
import { auditedTransaction } from '../audit'
import { scanSplitEvents } from '../services/split-discovery'
import { applyConfirmedSplit } from '../services/split-apply'
import type { SplitConfirmation } from '../services/split-discovery'
import {
  accountReconciliationSchema,
  corporateActionInputSchema,
  fundTradePolicyInputSchema,
  portfolioReviewInputSchema,
} from '../schemas'
import { compareProviderQuotes } from '../market'
import { savePortfolioReviewRecord } from '../services/reviews'
import { recordAccountReconciliationEvidence } from '../services/reconciliation'
import { createCorporateActionRecord, reverseCorporateActionRecord } from '../services/corporate-actions'
import { rebuildSnapshotsForFamily } from '../services/transactions'
import { loadEngineState } from '../queries'
import { audit, fail, refresh, requireWrite, type ActionResult } from './shared'

// ---------- 基金交易规则 ----------

export async function saveFundTradePolicy(input: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    const ctx = await requireWrite()
    const data = fundTradePolicyInputSchema.parse(input)
    const saved = await auditedTransaction(prisma, ctx.familyId, async (txDb) => {
      const asset = await txDb.asset.findFirst({ where: { id: data.assetId, familyId: ctx.familyId, cls: 'FUND' } })
      if (!asset) throw new Error('所选资产不是当前家庭的场外基金')
      const values = {
        purchaseFeeRate: data.purchaseFeeRate,
        redemptionFeeRules: JSON.stringify([...data.redemptionFeeRules].sort((a, b) => a.maxHoldingDays - b.maxHoldingDays)),
        purchaseSuspendedFrom: data.purchaseSuspendedFrom,
        purchaseSuspendedUntil: data.purchaseSuspendedUntil,
        sourceName: data.sourceName,
        sourceReference: data.sourceReference || null,
        note: data.note || null,
      }
      const existing = await txDb.fundTradePolicy.findFirst({ where: { familyId: ctx.familyId, assetId: asset.id } })
      const policy = existing
        ? await txDb.fundTradePolicy.update({ where: { id: existing.id }, data: values })
        : await txDb.fundTradePolicy.create({ data: { familyId: ctx.familyId, assetId: asset.id, ...values } })
      await audit(ctx, existing ? 'UPDATE' : 'CREATE', 'FundTradePolicy', policy.id, `${asset.symbol} ${asset.name} · ${data.sourceName}`, txDb)
      return policy
    })
    revalidatePath('/fund-operations')
    revalidatePath('/transactions')
    revalidatePath(`/positions/${data.assetId}`)
    return { ok: true, data: { id: saved.id } }
  } catch (e) {
    return fail(e)
  }
}

export async function deleteFundTradePolicy(id: string): Promise<ActionResult> {
  try {
    const ctx = await requireWrite()
    await auditedTransaction(prisma, ctx.familyId, async (txDb) => {
      const policy = await txDb.fundTradePolicy.findFirst({
        where: { id, familyId: ctx.familyId },
        include: { asset: true },
      })
      if (!policy) throw new Error('基金规则不存在')
      await txDb.fundTradePolicy.delete({ where: { id } })
      await audit(ctx, 'DELETE', 'FundTradePolicy', id, `${policy.asset.symbol} ${policy.asset.name}`, txDb)
    })
    revalidatePath('/fund-operations')
    revalidatePath('/transactions')
    return { ok: true }
  } catch (e) {
    return fail(e)
  }
}

// ---------- 公司行动账本 ----------

export async function checkSplitAnnouncements(): Promise<ActionResult> {
  try {
    const ctx = await requireWrite()
    const scan = await scanSplitEvents(prisma, ctx)
    revalidatePath('/corporate-actions')
    return { ok: true, warning: scan.errors.length ? `${scan.errors.length} 个标的检查失败，请查看详情` : undefined }
  } catch (error) { return fail(error) }
}

export async function confirmDiscoveredSplit(input: SplitConfirmation): Promise<ActionResult> {
  try {
    const ctx = await requireWrite()
    const result = await applyConfirmedSplit(prisma, ctx, input)
    for (const path of ['/corporate-actions', '/transactions', '/positions', '/watch', '/review', '/', '/health']) revalidatePath(path)
    return { ok: true, warning: result.warning }
  } catch (error) { return fail(error) }
}

export async function createCorporateAction(input: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    const ctx = await requireWrite()
    const data = corporateActionInputSchema.parse(input)
    const created = await auditedTransaction(prisma, ctx.familyId, async (txDb) => (
      createCorporateActionRecord(txDb, ctx, data)
    ), { timeout: 30_000 })
    const warning = await rebuildSnapshotsForFamily(prisma, ctx.familyId, created.affectedSince)
    for (const path of ['/corporate-actions', '/transactions', '/positions', '/watch', '/review', '/', '/health']) {
      revalidatePath(path)
    }
    return { ok: true, data: { id: created.id }, warning }
  } catch (e) {
    return fail(e)
  }
}

export async function reverseCorporateAction(id: string): Promise<ActionResult> {
  try {
    const ctx = await requireWrite()
    const reversed = await auditedTransaction(prisma, ctx.familyId, async (txDb) => (
      reverseCorporateActionRecord(txDb, ctx, id)
    ), { timeout: 30_000 })
    const warning = await rebuildSnapshotsForFamily(prisma, ctx.familyId, reversed.affectedSince)
    for (const path of ['/corporate-actions', '/transactions', '/positions', '/watch', '/review', '/', '/health']) {
      revalidatePath(path)
    }
    return { ok: true, warning }
  } catch (e) {
    return fail(e)
  }
}

// ---------- 行情源质量 ----------

export async function runMarketQualityCheck(): Promise<ActionResult<{
  checked: number
  comparable: number
  divergent: number
  failed: number
}>> {
  try {
    const ctx = await requireWrite()
    const state = await loadEngineState(ctx)
    const byAsset = new Map<string, { id: string; symbol: string; name: string; cls: 'STOCK' | 'ETF' | 'FUND'; value: number }>()
    for (const position of state.valued) {
      if (!['STOCK', 'ETF', 'FUND'].includes(position.asset.cls) || position.quantity <= 1e-9) continue
      const current = byAsset.get(position.assetId)
      const value = Math.abs(position.value)
      if (current) current.value += value
      else byAsset.set(position.assetId, {
        id: position.assetId,
        symbol: position.asset.symbol,
        name: position.asset.name,
        cls: position.asset.cls as 'STOCK' | 'ETF' | 'FUND',
        value,
      })
    }
    const subjects = [...byAsset.values()].sort((a, b) => b.value - a.value).slice(0, 20)
    const rows: Array<{
      assetId: string
      symbol: string
      name: string
      cls: string
      sources: Awaited<ReturnType<typeof compareProviderQuotes>>
      spreadBps: number | null
    }> = []
    for (let offset = 0; offset < subjects.length; offset += 4) {
      const batch = subjects.slice(offset, offset + 4)
      rows.push(...await Promise.all(batch.map(async (asset) => {
        const sources = await compareProviderQuotes(asset.symbol, { route: asset.cls === 'FUND' ? 'FUND' : 'AUTO' })
        const prices = sources.flatMap((source) => source.status === 'OK' && source.price != null ? [source.price] : [])
        const spreadBps = prices.length >= 2
          ? Math.round(((Math.max(...prices) - Math.min(...prices)) / Math.min(...prices)) * 1_000_000) / 100
          : null
        return { assetId: asset.id, symbol: asset.symbol, name: asset.name, cls: asset.cls, sources, spreadBps }
      })))
    }
    const summary = {
      checked: rows.length,
      comparable: rows.filter((row) => row.spreadBps != null).length,
      divergent: rows.filter((row) => row.spreadBps != null && row.spreadBps > 30).length,
      failed: rows.filter((row) => !row.sources.some((source) => source.status === 'OK')).length,
    }
    await auditedTransaction(prisma, ctx.familyId, async (txDb) => {
      await audit(ctx, 'MARKET_QUALITY_CHECK', 'MarketProvider', ctx.familyId, JSON.stringify({
        version: 1,
        checkedAt: new Date().toISOString(),
        thresholdBps: 30,
        summary,
        rows,
      }), txDb)
    })
    revalidatePath('/health/market')
    revalidatePath('/health')
    return { ok: true, data: summary }
  } catch (e) {
    return fail(e)
  }
}

/**
 * 记录外部账单与当前账本的核对凭证。凭证只追加审计证据，不直接调整资产或流水。
 */
export async function recordAccountReconciliation(input: unknown): Promise<ActionResult<{
  ledgerValueCny: number
  differenceCny: number
}>> {
  try {
    const ctx = await requireWrite()
    const data = accountReconciliationSchema.parse(input)
    const result = await recordAccountReconciliationEvidence(prisma, ctx, data)
    revalidatePath('/reconciliation')
    revalidatePath('/health')
    return { ok: true, data: result }
  } catch (e) {
    return fail(e)
  }
}

// ---------- 组合复盘 ----------

export async function savePortfolioReview(input: unknown): Promise<ActionResult<{
  id: string
  status: 'DRAFT' | 'COMPLETED'
  updatedAt: string
}>> {
  try {
    const ctx = await requireWrite()
    const data = portfolioReviewInputSchema.parse(input)
    const saved = await savePortfolioReviewRecord(prisma, ctx, data)
    revalidatePath('/review')
    return {
      ok: true,
      data: saved,
    }
  } catch (e) {
    return fail(e)
  }
}
