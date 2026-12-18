'use server'

import { revalidatePath } from 'next/cache'
import { prisma } from '../db'
import { scopedDb } from '../scoped'
import { auditedTransaction } from '../audit'
import {
  accountInputSchema,
  accountSettlementSchema,
  assetClassificationBatchSchema,
  assetInputSchema,
  assetUpdateSchema,
  goldQuantitySchema,
  liabilityEntryInputSchema,
  liabilityInputSchema,
} from '../schemas'
import { createsSettlementCycle } from '../engine/settlement-account'
import { parseTags, serializeTags } from '../engine/groups'
import { isInvestableAsset } from '../asset-classification'
import { UNASSIGNED_STRATEGY } from '../engine/strategy-allocation'
import { foldTransactions, type LedgerTx } from '../engine/ledger'
import { assessGoldGrams } from '../engine/gold-quantity'
import type { AssetInfo, AssetStyle } from '../engine/types'
import { audit, fail, refresh, requireWrite, type ActionResult } from './shared'

// ---------- 账户 / 资产 ----------

export async function createAccount(input: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    const ctx = await requireWrite()
    const data = accountInputSchema.parse(input)
    const acc = await auditedTransaction(prisma, ctx.familyId, async (txDb) => {
      const existing = await txDb.account.findFirst({
        where: { familyId: ctx.familyId, name: data.name },
        select: { id: true },
      })
      if (existing) throw new Error(`账户“${data.name}”已存在，无需重复创建`)
      const created = await txDb.account.create({ data: { ...data, familyId: ctx.familyId } })
      await audit(ctx, 'CREATE', 'Account', created.id, data.name, txDb)
      return created
    })
    revalidatePath('/accounts')
    return { ok: true, data: { id: acc.id } }
  } catch (e) {
    return fail(e)
  }
}

/** 配置交易账户的资金结算账户，并将其历史现金流水归集到新资金账户。 */
export async function updateAccountSettlement(
  accountId: string,
  input: unknown,
): Promise<ActionResult<{ moved: number }>> {
  try {
    const ctx = await requireWrite()
    const { settlementAccountId } = accountSettlementSchema.parse(input)
    const moved = await auditedTransaction(prisma, ctx.familyId, async (txDb) => {
      const account = await txDb.account.findFirst({ where: { id: accountId, familyId: ctx.familyId } })
      if (!account) throw new Error('账户不存在或不属于当前家庭')

      let settlementName = '未关联'
      if (settlementAccountId) {
        const target = await txDb.account.findFirst({ where: { id: settlementAccountId, familyId: ctx.familyId } })
        if (!target) throw new Error('资金账户不存在或不属于当前家庭')
        if (target.currency !== account.currency) throw new Error('资金账户必须与交易账户币种一致')
        const familyAccounts = await txDb.account.findMany({
          where: { familyId: ctx.familyId },
          select: { id: true, settlementAccountId: true },
        })
        if (createsSettlementCycle(accountId, settlementAccountId, familyAccounts)) {
          throw new Error('资金结算关系不能形成循环')
        }
        settlementName = target.name
      }

      await txDb.account.updateMany({
        where: { id: accountId, familyId: ctx.familyId },
        data: { settlementAccountId },
      })

      let movedCount = 0
      if (settlementAccountId && settlementAccountId !== accountId) {
        const trades = await txDb.transaction.findMany({
          where: { familyId: ctx.familyId, accountId, type: { in: ['BUY', 'SELL'] } },
          select: { id: true },
        })
        for (let i = 0; i < trades.length; i += 500) {
          const ids = trades.slice(i, i + 500).map((trade) => trade.id)
          const result = await txDb.transaction.updateMany({
            where: {
              familyId: ctx.familyId,
              settleOfId: { in: ids },
              accountId: { not: settlementAccountId },
            },
            data: { accountId: settlementAccountId },
          })
          movedCount += result.count
        }
        const cashAssets = await txDb.asset.findMany({
          where: { familyId: ctx.familyId, cls: 'CASH', currency: account.currency },
          select: { id: true },
        })
        for (let i = 0; i < cashAssets.length; i += 500) {
          const ids = cashAssets.slice(i, i + 500).map((asset) => asset.id)
          const result = await txDb.transaction.updateMany({
            where: {
              familyId: ctx.familyId,
              accountId,
              assetId: { in: ids },
            },
            data: { accountId: settlementAccountId },
          })
          movedCount += result.count
        }
      }

      await audit(
        ctx,
        'UPDATE',
        'Account',
        accountId,
        `资金账户：${settlementName}；归集历史现金流水 ${movedCount} 条`,
        txDb,
      )
      return movedCount
    })
    revalidatePath('/accounts')
    revalidatePath(`/accounts/${accountId}`)
    revalidatePath('/transactions')
    revalidatePath('/positions')
    revalidatePath('/')
    return { ok: true, data: { moved } }
  } catch (e) {
    return fail(e)
  }
}

export async function createAsset(input: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    const ctx = await requireWrite()
    const data = assetInputSchema.parse(input)
    const manual = data.cls === 'REAL_ESTATE' || data.cls === 'HUAWEI_STOCK' ? true : data.manual
    const tags = serializeTags(parseTags(data.tags))
    const asset = await auditedTransaction(prisma, ctx.familyId, async (txDb) => {
      const existing = await txDb.asset.findFirst({
        where: { familyId: ctx.familyId, symbol: data.symbol },
        select: { name: true },
      })
      if (existing) throw new Error(`代码 ${data.symbol} 已登记为“${existing.name}”，无需重复登记`)
      const created = await txDb.asset.create({ data: { ...data, tags, manual, familyId: ctx.familyId } })
      await audit(ctx, 'CREATE', 'Asset', created.id, `${data.symbol} ${data.name}`, txDb)
      return created
    })
    revalidatePath('/accounts')
    return { ok: true, data: { id: asset.id } }
  } catch (e) {
    return fail(e)
  }
}

/**
 * 更新资产。已有流水后代码、类别、币种与估值方式构成账本语义，不可改写；
 * 名称、标签、介绍与投资风格不改变历史计算，始终可维护。
 */
export async function updateAsset(id: string, input: unknown): Promise<ActionResult> {
  try {
    const ctx = await requireWrite()
    const data = assetUpdateSchema.parse(input)
    await auditedTransaction(prisma, ctx.familyId, async (txDb) => {
      const asset = await txDb.asset.findFirst({ where: { id, familyId: ctx.familyId } })
      if (!asset) throw new Error('资产不存在或不属于当前家庭')
      const transactionCount = await txDb.transaction.count({ where: { assetId: id, familyId: ctx.familyId } })
      const identityChanged = (
        (data.symbol != null && data.symbol !== asset.symbol)
        || (data.cls != null && data.cls !== asset.cls)
        || (data.currency != null && data.currency !== asset.currency)
        || (data.manual != null && data.manual !== asset.manual)
      )
      if (transactionCount > 0 && identityChanged) {
        throw new Error('该资产已绑定流水，代码、类别、币种和估值方式已锁定。如录入错误，请新建正确资产并冲正相关流水')
      }
      if (transactionCount === 0 && data.symbol != null && data.symbol !== asset.symbol) {
        const duplicate = await txDb.asset.findFirst({
          where: { familyId: ctx.familyId, symbol: data.symbol, id: { not: id } },
          select: { name: true },
        })
        if (duplicate) throw new Error(`代码 ${data.symbol} 已由资产“${duplicate.name}”使用`)
      }

      const patch: Record<string, unknown> = {
        ...(data.name != null ? { name: data.name } : {}),
        ...(data.tags != null ? { tags: serializeTags(parseTags(data.tags)) } : {}),
        ...(data.note !== undefined ? { note: data.note } : {}),
        ...(data.style !== undefined ? { style: data.style } : {}),
        ...(data.strategyGroup !== undefined ? { strategyGroup: data.strategyGroup === UNASSIGNED_STRATEGY ? '' : data.strategyGroup } : {}),
      }
      if (transactionCount === 0) {
        if (data.symbol != null) patch.symbol = data.symbol
        if (data.cls != null) patch.cls = data.cls
        if (data.currency != null) patch.currency = data.currency

        const nextClass = data.cls ?? asset.cls
        if (nextClass === 'REAL_ESTATE' || nextClass === 'HUAWEI_STOCK') {
          patch.manual = true
        } else if (nextClass === 'CASH') {
          patch.manual = false
        } else if (data.manual != null) {
          patch.manual = data.manual
        }
        if (!['STOCK', 'FUND', 'ETF'].includes(nextClass)) patch.style = null
      }

      await txDb.asset.update({ where: { id }, data: patch })
      await audit(ctx, 'UPDATE', 'Asset', id, JSON.stringify(patch), txDb)
    })
    revalidatePath(`/positions/${id}`)
    revalidatePath('/positions')
    revalidatePath('/accounts')
    revalidatePath('/health')
    revalidatePath('/allocation')
    revalidatePath('/watch')
    revalidatePath('/review/groups')
    revalidatePath('/positions/returns')
    revalidatePath('/review')
    revalidatePath('/')
    return { ok: true }
  } catch (e) {
    return fail(e)
  }
}

/** 为只有手工总市值的黄金补记克数。不改已有买卖，也不把金价换算成数量。 */
export async function correctGoldQuantity(input: unknown): Promise<ActionResult> {
  try {
    const ctx = await requireWrite()
    const data = goldQuantitySchema.parse(input)
    const affectedSince = await auditedTransaction(prisma, ctx.familyId, async (txDb) => {
      const asset = await txDb.asset.findFirst({ where: { id: data.assetId, familyId: ctx.familyId } })
      if (!asset) throw new Error('资产不存在或不属于当前家庭')
      if (asset.cls !== 'GOLD') throw new Error('只有黄金可以补记克数')
      const rows = await txDb.transaction.findMany({
        where: { familyId: ctx.familyId, assetId: asset.id },
        orderBy: { occurredAt: 'asc' },
      })
      const ledger: LedgerTx[] = rows.map((row) => ({
        id: row.id,
        accountId: row.accountId,
        assetId: row.assetId,
        type: row.type,
        quantity: row.quantity == null ? null : Number(row.quantity),
        price: row.price == null ? null : Number(row.price),
        amount: Number(row.amount),
        fee: Number(row.fee),
        occurredAt: row.occurredAt,
        assetClass: 'GOLD',
        voidedAt: row.voidedAt,
      }))
      const assessment = assessGoldGrams(ledger, asset.id)
      if (assessment.reliable) throw new Error('账本已有克数，不会改写持仓')
      const quantity = foldTransactions(ledger).reduce((sum, position) => sum + position.quantity, 0)
      if (Math.abs(quantity) > 1e-6) throw new Error('账本已有克数，不会改写持仓')
      const accountId = rows.at(-1)?.accountId
      if (!accountId) throw new Error('没有可记入的账户')
      const occurredAt = new Date()
      await txDb.transaction.create({
        data: {
          familyId: ctx.familyId,
          accountId,
          assetId: asset.id,
          type: 'SHARE_ADJUSTMENT',
          quantity: data.grams,
          price: null,
          amount: 0,
          fee: 0,
          occurredAt,
          note: '克数更正',
        },
      })
      const suggestion = assessment.suggestion
      const costBasis = foldTransactions(ledger).reduce((sum, position) => sum + position.costBasis, 0)
      if (
        data.applyBuyCost
        && suggestion
        && Math.abs(suggestion.grams - data.grams) <= 0.01
        && suggestion.costAmount > 0
        && Math.abs(costBasis) <= 0.01
      ) {
        await txDb.transaction.create({
          data: {
            familyId: ctx.familyId,
            accountId,
            assetId: asset.id,
            type: 'COST_ADJUSTMENT',
            quantity: null,
            price: null,
            amount: suggestion.costAmount,
            fee: 0,
            occurredAt,
            note: '按买入金额补记成本',
          },
        })
      }
      await audit(ctx, 'CREATE', 'Transaction', asset.id, `黄金克数更正 ${data.grams} 克`, txDb)
      return occurredAt
    })
    await refresh(ctx, affectedSince)
    revalidatePath(`/positions/${data.assetId}`)
    revalidatePath('/positions')
    revalidatePath('/watch')
    revalidatePath('/review')
    revalidatePath('/')
    return { ok: true }
  } catch (e) {
    return fail(e)
  }
}

/** 一次提交结构页的分类草稿；全部校验通过后才写入，失败则整批回滚。 */
export async function updateAssetClassifications(input: unknown): Promise<ActionResult<{
  count: number
  saved: { id: string; name: string; style: AssetStyle | null; strategyGroup: string; tags: string }[]
}>> {
  try {
    const ctx = await requireWrite()
    const data = assetClassificationBatchSchema.parse(input)
    const saved = await auditedTransaction(prisma, ctx.familyId, async (txDb) => {
      const assets = await txDb.asset.findMany({
        where: { familyId: ctx.familyId, id: { in: data.changes.map((change) => change.id) } },
        select: { id: true, name: true, cls: true, manual: true },
      })
      if (assets.length !== data.changes.length) throw new Error('部分资产不存在或不属于当前家庭，请刷新后重试')
      const assetById = new Map(assets.map((asset) => [asset.id, asset]))
      const result: { id: string; name: string; style: AssetStyle | null; strategyGroup: string; tags: string }[] = []
      for (const change of data.changes) {
        const asset = assetById.get(change.id)!
        if (!isInvestableAsset(asset)) throw new Error(`${asset.name}不属于可投资资产，不能在此修改分组`)
        if (!['STOCK', 'FUND', 'ETF'].includes(asset.cls) && change.style != null) {
          throw new Error(`${asset.name}不支持投资风格分类`)
        }
        const patch = {
          ...(change.style !== undefined ? { style: change.style } : {}),
          ...(change.strategyGroup !== undefined ? { strategyGroup: change.strategyGroup === UNASSIGNED_STRATEGY ? '' : change.strategyGroup } : {}),
          ...(change.tags !== undefined ? { tags: serializeTags(parseTags(change.tags)) } : {}),
        }
        const updated = await txDb.asset.update({ where: { id: asset.id }, data: patch, select: { style: true, strategyGroup: true, tags: true } })
        await audit(ctx, 'UPDATE', 'Asset', asset.id, JSON.stringify(patch), txDb)
        result.push({ id: asset.id, name: asset.name, ...updated })
      }
      return result
    }, { timeout: 20_000 })
    revalidatePath('/positions')
    revalidatePath('/allocation')
    revalidatePath('/watch')
    revalidatePath('/positions/returns')
    revalidatePath('/review/groups')
    revalidatePath('/review')
    revalidatePath('/accounts')
    revalidatePath('/')
    return { ok: true, data: { count: saved.length, saved } }
  } catch (e) {
    return fail(e)
  }
}

/** 仅删除尚未产生任何流水的误建资产，避免级联删除破坏账本审计链。 */
export async function deleteAsset(id: string): Promise<ActionResult> {
  try {
    const ctx = await requireWrite()
    await auditedTransaction(prisma, ctx.familyId, async (txDb) => {
      const asset = await txDb.asset.findFirst({ where: { id, familyId: ctx.familyId } })
      if (!asset) throw new Error('资产不存在或不属于当前家庭')
      const transactionCount = await txDb.transaction.count({ where: { assetId: id, familyId: ctx.familyId } })
      if (transactionCount > 0) {
        throw new Error(`该资产已有 ${transactionCount} 条流水，为保留完整账本和审计记录，不能删除`)
      }
      await txDb.asset.delete({ where: { id } })
      await audit(ctx, 'DELETE', 'Asset', id, `${asset.symbol} ${asset.name}`, txDb)
    })
    revalidatePath('/positions')
    revalidatePath('/accounts')
    revalidatePath('/health')
    revalidatePath('/allocation')
    revalidatePath('/')
    return { ok: true }
  } catch (e) {
    return fail(e)
  }
}

// ---------- 负债 ----------

export async function createLiability(input: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    const ctx = await requireWrite()
    const data = liabilityInputSchema.parse(input)
    const liab = await auditedTransaction(prisma, ctx.familyId, async (txDb) => {
      const created = await txDb.liability.create({ data: { ...data, familyId: ctx.familyId } })
      await audit(ctx, 'CREATE', 'Liability', created.id, data.name, txDb)
      return created
    })
    const warning = await refresh(ctx)
    return { ok: true, data: { id: liab.id }, warning }
  } catch (e) {
    return fail(e)
  }
}

export async function addLiabilityEntry(input: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    const ctx = await requireWrite()
    const data = liabilityEntryInputSchema.parse(input)
    const entry = await auditedTransaction(prisma, ctx.familyId, async (txDb) => {
      const liability = await txDb.liability.findFirst({ where: { id: data.liabilityId, familyId: ctx.familyId } })
      if (!liability) throw new Error('负债不存在或不属于当前家庭')
      const created = await txDb.liabilityEntry.create({ data: { ...data, familyId: ctx.familyId } })
      await audit(ctx, 'CREATE', 'LiabilityEntry', created.id, `${data.type} ${data.amount}`, txDb)
      return created
    })
    const warning = await refresh(ctx, data.occurredAt)
    return { ok: true, data: { id: entry.id }, warning }
  } catch (e) {
    return fail(e)
  }
}
