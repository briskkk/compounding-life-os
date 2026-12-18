'use server'

import { revalidatePath } from 'next/cache'
import { createHash } from 'node:crypto'
import { prisma } from '../db'
import { scopedDb } from '../scoped'
import { getSessionOrThrow } from '../session'
import { auditedTransaction } from '../audit'
import { isUniqueViolation, normalizeRequestKey, requestHashOf } from '../idempotency'
import { txInputSchema } from '../schemas'
import { csvDuplicateKeys, parseCsvRows, parsedTxKey, type CsvColumnMapping, type CsvLookup, type ParsedTx } from '../csv'
import { buildSettlementLegs } from '../engine/settlement'
import { fundSettlementDate, isQdiiFund } from '../engine/fund-order'
import { type TransactionDraft } from '../transaction-rules'
import {
  cashSettlementOf,
  createTransactionRecord,
  reverseTransactionRecord,
  routedAccountIdForAsset,
  validateTransaction,
} from '../services/transactions'
import {
  confirmFundOfficialNavRecord,
  confirmFundSettlementRecord,
  previewFundOfficialNavRecord,
  type FundNavConfirmationPreview,
} from '../services/fund-confirmations'
import { audit, fail, refresh, requireWrite, type ActionResult } from './shared'

// ---------- 流水 ----------

export async function createTransaction(
  input: unknown,
  clientRequestKey?: string,
): Promise<ActionResult<{ id: string; replayed: boolean }>> {
  try {
    const ctx = await requireWrite()
    const data = txInputSchema.parse(input)
    // 幂等键复用 APP 写入通道的语义：同键同体视为重放，同键异体拒绝
    const requestKey = normalizeRequestKey(clientRequestKey)
    const requestHash = requestKey ? requestHashOf(data) : null
    if (requestKey) {
      const existing = await prisma.transaction.findFirst({
        where: { familyId: ctx.familyId, clientRequestId: requestKey },
        select: { id: true, clientRequestHash: true },
      })
      if (existing) {
        if (existing.clientRequestHash !== requestHash) {
          return { ok: false, error: '这次提交已在账本中记录过，但内容与本次不同；请刷新页面后重新录入' }
        }
        return { ok: true, data: { id: existing.id, replayed: true } }
      }
    }
    try {
      const { id: txId, affectedSince } = await auditedTransaction(prisma, ctx.familyId, (txDb) =>
        createTransactionRecord(txDb, ctx, data, {
          clientRequestId: requestKey ?? undefined,
          clientRequestHash: requestHash ?? undefined,
        }),
      )
      const warning = await refresh(ctx, affectedSince)
      return { ok: true, data: { id: txId, replayed: false }, warning }
    } catch (e) {
      // 并发重复提交撞唯一约束时按重放处理，不向用户报错
      if (requestKey && isUniqueViolation(e)) {
        const existing = await prisma.transaction.findFirst({
          where: { familyId: ctx.familyId, clientRequestId: requestKey },
          select: { id: true, clientRequestHash: true },
        })
        if (existing?.clientRequestHash === requestHash) {
          return { ok: true, data: { id: existing.id, replayed: true } }
        }
      }
      throw e
    }
  } catch (e) {
    return fail(e)
  }
}

/** 冲正：作废原流水及其结算腿，并留下 REVERSAL 标记流水 */
export async function reverseTransaction(id: string): Promise<ActionResult> {
  try {
    const ctx = await requireWrite()
    const { affectedSince } = await auditedTransaction(prisma, ctx.familyId, (txDb) => reverseTransactionRecord(txDb, ctx, id))
    const warning = await refresh(ctx, affectedSince)
    return { ok: true, warning }
  } catch (e) {
    return fail(e)
  }
}

/** 以成交净值日的官方净值替换估算基金流水；原流水通过冲正保留。 */
export async function previewFundOfficialNav(id: string): Promise<ActionResult<FundNavConfirmationPreview>> {
  try {
    const ctx = await getSessionOrThrow()
    const preview = await previewFundOfficialNavRecord(prisma, ctx, id)
    return { ok: true, data: preview }
  } catch (e) {
    return fail(e)
  }
}

/** 核对平台成交单后，以成交日官方净值替换原流水；原流水通过冲正保留。 */
export async function confirmFundOfficialNav(id: string, confirmedQuantity?: number, confirmedFee?: number, confirmedNetAmount?: number): Promise<ActionResult<{
  id: string
  oldPrice: number
  newPrice: number
  oldQuantity: number
  newQuantity: number
}>> {
  try {
    const ctx = await requireWrite()
    const { warning, ...corrected } = await confirmFundOfficialNavRecord(prisma, ctx, id, confirmedQuantity, confirmedFee, confirmedNetAmount)
    revalidatePath('/transactions')
    revalidatePath('/fund-confirmations')
    revalidatePath('/health')
    revalidatePath('/')
    return { ok: true, data: corrected, warning }
  } catch (e) {
    return fail(e)
  }
}

/** 标记基金赎回结算已由用户按外部账单核对；不修改账本金额。 */
export async function confirmFundSettlement(id: string): Promise<ActionResult> {
  try {
    const ctx = await requireWrite()
    await confirmFundSettlementRecord(prisma, ctx, id)
    revalidatePath('/health')
    revalidatePath('/accounts')
    return { ok: true }
  } catch (e) {
    return fail(e)
  }
}

// ---------- CSV 导入 ----------

export async function importTransactions(
  rows: Record<string, string>[],
  settle = false,
  meta?: { sourceName?: string; mapping?: CsvColumnMapping },
): Promise<ActionResult<{
  batchId: string
  imported: number
  failed: number
  duplicates: number
  errors: { row: number; errors: string[] }[]
  duplicateBatch: boolean
  totalAmount: number
  totalFees: number
}>> {
  try {
    const ctx = await requireWrite()
    if (rows.length > 2000) return { ok: false, error: '单次最多导入 2000 行，请拆分文件后重试' }
    const canonicalRows = rows.map((row) => Object.fromEntries(
      Object.entries(row)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, value]) => [key.trim(), String(value ?? '').trim()]),
    ))
    const contentHash = createHash('sha256')
      .update(JSON.stringify({ version: 1, settle, rows: canonicalRows }))
      .digest('hex')
    const existingBatch = await prisma.importBatch.findUnique({
      where: { familyId_contentHash: { familyId: ctx.familyId, contentHash } },
    })
    if (existingBatch) {
      return {
        ok: true,
        data: {
          batchId: existingBatch.id,
          imported: 0,
          failed: existingBatch.failedCount,
          duplicates: existingBatch.duplicateCount,
          errors: [],
          duplicateBatch: true,
          totalAmount: Number(existingBatch.totalAmount),
          totalFees: Number(existingBatch.totalFees),
        },
      }
    }
    const db = scopedDb(prisma, ctx)
    const [accounts, assets] = await Promise.all([db.account.findMany(), db.asset.findMany()])
    const lookup: CsvLookup = {
      accountByName: new Map(accounts.map((a) => [a.name, a.id])),
      assetBySymbol: new Map(assets.map((a) => [a.symbol.toUpperCase(), a.id])),
      assetInfoById: new Map(assets.map((a) => [a.id, a])),
    }
    const parsed = parseCsvRows(rows, lookup)
    const validCandidates = parsed.filter((r): r is typeof r & { tx: ParsedTx } => r.ok && r.tx != null)
    const failed = parsed.filter((r) => !r.ok).map((r) => ({ row: r.row, errors: r.errors }))
    const dateTimes = validCandidates.map((row) => row.tx.occurredAt.getTime())
    const existingRows = dateTimes.length === 0 ? [] : await prisma.transaction.findMany({
      where: {
        familyId: ctx.familyId,
        occurredAt: { gte: new Date(Math.min(...dateTimes) - 86400000), lte: new Date(Math.max(...dateTimes) + 86400000) },
        voidedAt: null,
        internal: false,
        type: { not: 'REVERSAL' },
      },
    })
    const knownKeys = new Set(existingRows.map((tx) => parsedTxKey({
      accountId: tx.accountId,
      assetId: tx.assetId,
      type: tx.type,
      quantity: tx.quantity == null ? null : Number(tx.quantity),
      price: tx.price == null ? null : Number(tx.price),
      amount: Number(tx.amount),
      fee: Number(tx.fee),
      occurredAt: tx.occurredAt,
      note: tx.note,
    })))
    const seenKeys = new Set<string>()
    const duplicates: { row: number; reason: string }[] = []
    const valid = validCandidates.filter((row) => {
      const key = parsedTxKey(row.tx)
      const alreadyRecorded = csvDuplicateKeys(row, lookup).some((candidate) => knownKeys.has(candidate))
      if (alreadyRecorded || seenKeys.has(key)) {
        duplicates.push({ row: row.row, reason: alreadyRecorded ? '账本已有相同流水' : '文件内重复行' })
        return false
      }
      seenKeys.add(key)
      return true
    })
    const toCreate = valid.map((r) => ({
      ...r.tx,
      note: r.tx.note,
      importRowHash: createHash('sha256').update(parsedTxKey(r.tx)).digest('hex'),
    }))
    const totalAmount = toCreate.reduce((sum, tx) => sum + tx.amount, 0)
    const totalFees = toCreate.reduce((sum, tx) => sum + tx.fee, 0)
    const batchId = await auditedTransaction(
        prisma,
        ctx.familyId,
        async (txDb) => {
          const batch = await txDb.importBatch.create({
            data: {
              familyId: ctx.familyId,
              contentHash,
              sourceName: meta?.sourceName?.trim().slice(0, 160) || null,
              rowCount: rows.length,
              importedCount: valid.length,
              failedCount: failed.length,
              duplicateCount: duplicates.length,
              settleCash: settle,
              totalAmount,
              totalFees,
              issuesJson: JSON.stringify({ failed, duplicates }),
              mappingJson: JSON.stringify(meta?.mapping ?? {}),
              createdBy: ctx.memberId,
            },
          })
          for (const tx of toCreate) {
            const accountId = await routedAccountIdForAsset(txDb, ctx.familyId, tx.accountId, tx.assetId)
            const entry = { ...tx, accountId }
            const validated = await validateTransaction(txDb, ctx, { ...entry, type: entry.type as TransactionDraft['type'] })
            const settlementDate = entry.type === 'SELL' && validated.asset.cls === 'FUND' && validated.navDate
              ? fundSettlementDate(validated.navDate, { qdii: isQdiiFund(validated.asset.symbol, validated.asset.name) })
              : null
            const created = await txDb.transaction.create({
              data: {
                familyId: ctx.familyId,
                accountId: entry.accountId,
                assetId: tx.assetId,
                type: tx.type,
                quantity: tx.quantity,
                price: tx.price,
                amount: tx.amount,
                fee: tx.fee,
                occurredAt: tx.occurredAt,
                navDate: validated.navDate,
                settlementDate,
                note: tx.note,
                importRowHash: tx.importRowHash,
                importBatchId: batch.id,
              },
            })
            const needsSettlement = settle && ['BUY', 'SELL', 'DIVIDEND', 'INTEREST', 'FEE'].includes(entry.type)
            const settlement = needsSettlement ? await cashSettlementOf(txDb, ctx.familyId, entry.accountId) : null
            if (needsSettlement && !settlement) {
              throw new Error('CSV 中存在未配置资金账户的交易账户；请先完成账户配置，或关闭现金联动结算')
            }
            if (settlement) {
              const legs = buildSettlementLegs(entry as ParsedTx, settlement.cashAssetId, settlement.accountId, {
                settleAt: settlementDate ?? undefined,
              })
              for (const leg of legs) {
                await txDb.transaction.create({
                  data: {
                    familyId: ctx.familyId,
                    ...leg,
                    note: `结算 · CSV #${created.id.slice(0, 8)}`,
                    settleOfId: created.id,
                    importBatchId: batch.id,
                  },
                })
              }
            }
          }
          await audit(
            ctx,
            'IMPORT',
            'ImportBatch',
            batch.id,
            `CSV 导入 ${valid.length} 条，重复 ${duplicates.length} 条，失败 ${failed.length} 条；金额 ${totalAmount.toFixed(2)}，费用 ${totalFees.toFixed(2)}${settle ? '（含现金结算）' : ''}`,
            txDb,
          )
          return batch.id
        },
        { timeout: 30_000 },
      )
    if (valid.length > 0) {
      const affectedSince = valid.reduce(
        (earliest, r) => (r.tx && r.tx.occurredAt.getTime() < earliest.getTime() ? r.tx.occurredAt : earliest),
        new Date(),
      )
      const warning = await refresh(ctx, affectedSince)
      return {
        ok: true,
        data: { batchId, imported: valid.length, failed: failed.length, duplicates: duplicates.length, errors: failed, duplicateBatch: false, totalAmount, totalFees },
        warning,
      }
    }
    return {
      ok: true,
      data: { batchId, imported: 0, failed: failed.length, duplicates: duplicates.length, errors: failed, duplicateBatch: false, totalAmount, totalFees },
    }
  } catch (e) {
    return fail(e)
  }
}
