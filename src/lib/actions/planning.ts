'use server'

import { revalidatePath } from 'next/cache'
import { prisma } from '../db'
import { scopedDb } from '../scoped'
import { auditedTransaction } from '../audit'
import {
  allocationTargetsInputSchema,
  cashPlanInputSchema,
  investmentPlanBatchInputSchema,
  investmentPlanBuysInputSchema,
  investmentPlanEditSchema,
  investmentPlanInputSchema,
  investmentPlanNoBuyWindowSchema,
  strategyTargetsInputSchema,
  txInputSchema,
} from '../schemas'
import { isInvestableAsset } from '../asset-classification'
import { UNASSIGNED_STRATEGY } from '../engine/strategy-allocation'
import { dateKeyAt } from '../engine/watch-market'
import { scheduledDatesInMonth } from '../engine/investment-plan'
import { fundSettlementDate, isQdiiFund } from '../engine/fund-order'
import {
  createTransactionRecord,
  routedAccountIdForAsset,
} from '../services/transactions'
import { audit, fail, refresh, requireWrite, type ActionResult } from './shared'

// ---------- 组合计划（不写入交易账本） ----------

export async function saveAllocationTargets(input: unknown): Promise<ActionResult> {
  try {
    const ctx = await requireWrite()
    const data = allocationTargetsInputSchema.parse(input)
    await auditedTransaction(prisma, ctx.familyId, async (txDb) => {
      await txDb.allocationTarget.deleteMany({ where: { familyId: ctx.familyId } })
      await txDb.allocationTarget.createMany({
        data: data.targets.map((target) => ({ familyId: ctx.familyId, ...target })),
      })
      await audit(ctx, 'UPDATE', 'AllocationTarget', ctx.familyId, '更新资产大类目标配置', txDb)
    })
    revalidatePath('/allocation')
    revalidatePath('/')
    return { ok: true }
  } catch (e) {
    return fail(e)
  }
}

export async function saveStrategyTargets(input: unknown): Promise<ActionResult> {
  try {
    const ctx = await requireWrite()
    const data = strategyTargetsInputSchema.parse(input)
    await auditedTransaction(prisma, ctx.familyId, async (txDb) => {
      await txDb.strategyTarget.deleteMany({ where: { familyId: ctx.familyId } })
      await txDb.strategyTarget.createMany({
        data: data.targets.map((target) => ({ familyId: ctx.familyId, ...target })),
      })
      await audit(ctx, 'UPDATE', 'StrategyTarget', ctx.familyId, '更新自定义组合目标', txDb)
    })
    revalidatePath('/allocation')
    revalidatePath('/positions')
    return { ok: true }
  } catch (e) {
    return fail(e)
  }
}

export async function clearStrategyTargets(): Promise<ActionResult> {
  try {
    const ctx = await requireWrite()
    await auditedTransaction(prisma, ctx.familyId, async (txDb) => {
      await txDb.strategyTarget.deleteMany({ where: { familyId: ctx.familyId } })
      await audit(ctx, 'DELETE', 'StrategyTarget', ctx.familyId, '清除自定义组合目标', txDb)
    })
    revalidatePath('/allocation')
    revalidatePath('/positions')
    return { ok: true }
  } catch (e) {
    return fail(e)
  }
}

export async function createCashPlan(input: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    const ctx = await requireWrite()
    const data = cashPlanInputSchema.parse(input)
    const plan = await auditedTransaction(prisma, ctx.familyId, async (txDb) => {
      if (data.accountId) {
        const account = await txDb.account.findFirst({ where: { id: data.accountId, familyId: ctx.familyId } })
        if (!account) throw new Error('所选账户不存在或不属于当前家庭')
      }
      const created = await txDb.cashPlan.create({
        data: { familyId: ctx.familyId, ...data },
      })
      await audit(ctx, 'CREATE', 'CashPlan', created.id, `${created.title} · ${created.direction}`, txDb)
      return created
    })
    revalidatePath('/accounts')
    return { ok: true, data: { id: plan.id } }
  } catch (e) {
    return fail(e)
  }
}

export async function deleteCashPlan(id: string): Promise<ActionResult> {
  try {
    const ctx = await requireWrite()
    await auditedTransaction(prisma, ctx.familyId, async (txDb) => {
      const plan = await txDb.cashPlan.findFirst({ where: { id, familyId: ctx.familyId } })
      if (!plan) throw new Error('计划事项不存在')
      await txDb.cashPlan.delete({ where: { id } })
      await audit(ctx, 'DELETE', 'CashPlan', id, plan.title, txDb)
    })
    revalidatePath('/accounts')
    return { ok: true }
  } catch (e) {
    return fail(e)
  }
}

export async function createInvestmentPlan(input: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    const ctx = await requireWrite()
    const data = investmentPlanInputSchema.parse(input)
    const plan = await auditedTransaction(prisma, ctx.familyId, async (txDb) => {
      const assets = await txDb.asset.findMany({
        where: { familyId: ctx.familyId, id: { in: data.assetIds } },
        orderBy: { symbol: 'asc' },
      })
      if (assets.length !== data.assetIds.length) throw new Error('部分执行资产不存在或不属于当前家庭')
      const invalid = assets.filter((asset) => !['STOCK', 'FUND', 'ETF', 'GOLD'].includes(asset.cls))
      if (invalid.length > 0) throw new Error('定投计划只支持股票、基金、ETF 或黄金')
      const currencies = new Set(assets.map((asset) => asset.currency))
      if (currencies.size !== 1) throw new Error('同一计划的候选资产必须使用相同币种')
      const currency = assets[0].currency

      let accountName = '全部账户'
      if (data.accountId) {
        const account = await txDb.account.findFirst({ where: { id: data.accountId, familyId: ctx.familyId } })
        if (!account) throw new Error('所选账户不存在或不属于当前家庭')
        if (account.currency !== currency) throw new Error('计划账户与候选资产的币种必须一致')
        accountName = account.name
      }

      const occupied = await txDb.investmentPlanAsset.findMany({
        where: {
          familyId: ctx.familyId,
          assetId: { in: data.assetIds },
          plan: {
            status: 'ACTIVE',
            AND: [
              { OR: [{ endDate: null }, { endDate: { gte: new Date() } }] },
              ...(data.accountId ? [{ OR: [{ accountId: data.accountId }, { accountId: null }] }] : []),
            ],
          },
        },
        include: { asset: true, plan: { include: { account: true } } },
      })
      if (occupied.length > 0) {
        const conflict = occupied[0]
        const scope = conflict.plan.account?.name ?? '全部账户'
        throw new Error(`${conflict.asset.symbol} 已在「${scope}」的有效计划「${conflict.plan.name}」中，请先结束或调整原计划`)
      }

      const created = await txDb.investmentPlan.create({
        data: {
          familyId: ctx.familyId,
          accountId: data.accountId,
          name: data.name,
          amount: data.amount,
          currency,
          cadence: data.cadence,
          scheduleDay: data.scheduleDay,
          startDate: data.startDate,
          endDate: data.endDate,
          note: data.note,
        },
      })
      await txDb.investmentPlanAsset.createMany({
        data: assets.map((asset) => ({
          familyId: ctx.familyId,
          planId: created.id,
          assetId: asset.id,
        })),
      })
      await audit(
        ctx,
        'CREATE',
        'InvestmentPlan',
        created.id,
        `${created.name} · ${created.cadence} · ${created.amount} ${currency} · ${accountName} · ${assets.map((asset) => asset.symbol).join(',')}`,
        txDb,
      )
      return created
    })
    revalidatePath('/investment-plans')
    revalidatePath('/accounts')
    return { ok: true, data: { id: plan.id } }
  } catch (e) {
    return fail(e)
  }
}

export async function createInvestmentPlanBatch(input: unknown): Promise<ActionResult<{ ids: string[]; count: number }>> {
  try {
    const ctx = await requireWrite()
    const data = investmentPlanBatchInputSchema.parse(input)
    const createdIds = await auditedTransaction(prisma, ctx.familyId, async (txDb) => {
      const assetIds = data.entries.map((entry) => entry.assetId)
      const assets = await txDb.asset.findMany({
        where: { familyId: ctx.familyId, id: { in: assetIds } },
        orderBy: { symbol: 'asc' },
      })
      if (assets.length !== assetIds.length) throw new Error('部分执行资产不存在或不属于当前家庭')
      const invalid = assets.filter((asset) => !['STOCK', 'FUND', 'ETF', 'GOLD'].includes(asset.cls))
      if (invalid.length > 0) throw new Error('定投计划只支持股票、基金、ETF 或黄金')
      const currencies = new Set(assets.map((asset) => asset.currency))
      if (currencies.size !== 1) throw new Error('同一批计划的资产必须使用相同币种')
      const currency = assets[0].currency

      let accountName = '全部账户'
      if (data.accountId) {
        const account = await txDb.account.findFirst({ where: { id: data.accountId, familyId: ctx.familyId } })
        if (!account) throw new Error('所选账户不存在或不属于当前家庭')
        if (account.currency !== currency) throw new Error('计划账户与执行资产的币种必须一致')
        accountName = account.name
      }

      const occupied = await txDb.investmentPlanAsset.findMany({
        where: {
          familyId: ctx.familyId,
          assetId: { in: assetIds },
          plan: {
            status: 'ACTIVE',
            AND: [
              { OR: [{ endDate: null }, { endDate: { gte: new Date() } }] },
              ...(data.accountId ? [{ OR: [{ accountId: data.accountId }, { accountId: null }] }] : []),
            ],
          },
        },
        include: { asset: true, plan: { include: { account: true } } },
      })
      if (occupied.length > 0) {
        const conflict = occupied[0]
        const scope = conflict.plan.account?.name ?? '全部账户'
        throw new Error(`${conflict.asset.symbol} 已在「${scope}」的有效计划「${conflict.plan.name}」中，请先结束或调整原计划`)
      }

      const entryByAssetId = new Map(data.entries.map((entry) => [entry.assetId, entry]))
      const ids: string[] = []
      for (const asset of assets) {
        const entry = entryByAssetId.get(asset.id)!
        const created = await txDb.investmentPlan.create({
          data: {
            familyId: ctx.familyId,
            accountId: data.accountId,
            name: asset.name,
            amount: entry.amount,
            currency,
            cadence: data.cadence,
            scheduleDay: data.scheduleDay,
            startDate: data.startDate,
            endDate: data.endDate,
            note: data.note,
          },
        })
        await txDb.investmentPlanAsset.create({
          data: { familyId: ctx.familyId, planId: created.id, assetId: asset.id },
        })
        await audit(
          ctx,
          'CREATE',
          'InvestmentPlan',
          created.id,
          `${created.name} · ${created.cadence} · ${created.amount} ${currency} · ${accountName} · ${asset.symbol} · 批量创建`,
          txDb,
        )
        ids.push(created.id)
      }
      return ids
    })
    revalidatePath('/investment-plans')
    revalidatePath('/accounts')
    return { ok: true, data: { ids: createdIds, count: createdIds.length } }
  } catch (e) {
    return fail(e)
  }
}

/** 编辑计划：ADR-028 —— 只影响未来计划节点，历史流水与未买证据不动。 */
export async function updateInvestmentPlan(input: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    const ctx = await requireWrite()
    const data = investmentPlanEditSchema.parse(input)
    const summary = await auditedTransaction(prisma, ctx.familyId, async (txDb) => {
      const plan = await txDb.investmentPlan.findFirst({
        where: { id: data.id, familyId: ctx.familyId },
        include: { assets: true, account: true },
      })
      if (!plan) throw new Error('定投计划不存在')

      const assets = await txDb.asset.findMany({
        where: { familyId: ctx.familyId, id: { in: data.assetIds } },
        orderBy: { symbol: 'asc' },
      })
      if (assets.length !== data.assetIds.length) throw new Error('部分执行资产不存在或不属于当前家庭')
      const invalid = assets.filter((asset) => !['STOCK', 'FUND', 'ETF', 'GOLD'].includes(asset.cls))
      if (invalid.length > 0) throw new Error('定投计划只支持股票、基金、ETF 或黄金')
      const currencies = new Set(assets.map((asset) => asset.currency))
      if (currencies.size !== 1) throw new Error('同一计划的候选资产必须使用相同币种')
      const currency = assets[0].currency

      let accountName = '全部账户'
      if (data.accountId) {
        const account = await txDb.account.findFirst({ where: { id: data.accountId, familyId: ctx.familyId } })
        if (!account) throw new Error('所选账户不存在或不属于当前家庭')
        if (account.currency !== currency) throw new Error('计划账户与候选资产的币种必须一致')
        accountName = account.name
      }

      // 资产占用冲突：排除本计划自身
      const occupied = await txDb.investmentPlanAsset.findMany({
        where: {
          familyId: ctx.familyId,
          assetId: { in: data.assetIds },
          planId: { not: plan.id },
          plan: {
            status: 'ACTIVE',
            AND: [
              { OR: [{ endDate: null }, { endDate: { gte: new Date() } }] },
              ...(data.accountId ? [{ OR: [{ accountId: data.accountId }, { accountId: null }] }] : []),
            ],
          },
        },
        include: { asset: true, plan: { include: { account: true } } },
      })
      if (occupied.length > 0) {
        const conflict = occupied[0]
        const scope = conflict.plan.account?.name ?? '全部账户'
        throw new Error(`${conflict.asset.symbol} 已在「${scope}」的有效计划「${conflict.plan.name}」中，请先结束或调整原计划`)
      }

      const changes = [
        plan.name !== data.name ? `名称 ${plan.name} → ${data.name}` : null,
        Number(plan.amount) !== data.amount ? `每期 ${Number(plan.amount)} → ${data.amount}` : null,
        plan.cadence !== data.cadence ? `节奏 ${plan.cadence} → ${data.cadence}` : null,
        plan.scheduleDay !== data.scheduleDay ? `执行日 ${plan.scheduleDay ?? '—'} → ${data.scheduleDay ?? '—'}` : null,
        plan.accountId !== data.accountId ? `账户 ${plan.account?.name ?? '全部'} → ${accountName}` : null,
      ].filter((item): item is string => item != null)
      const assetChanged = plan.assets.map((item) => item.assetId).sort().join(',') !== assets.map((asset) => asset.id).sort().join(',')
      const detail = `${data.name} · ${changes.length > 0 ? changes.join('；') : '仅更新说明'}${assetChanged ? '；候选资产已更新' : ''}`
        + `\n历史流水与已核对证据不变；新节奏自 ${data.startDate.toISOString().slice(0, 10)} 起生效`

      await txDb.investmentPlan.update({
        where: { id: plan.id },
        data: {
          name: data.name,
          amount: data.amount,
          currency,
          cadence: data.cadence,
          scheduleDay: data.scheduleDay,
          startDate: data.startDate,
          endDate: data.endDate,
          accountId: data.accountId,
          note: data.note,
        },
      })
      if (assetChanged) {
        await txDb.investmentPlanAsset.deleteMany({ where: { planId: plan.id } })
        await txDb.investmentPlanAsset.createMany({
          data: assets.map((asset) => ({ familyId: ctx.familyId, planId: plan.id, assetId: asset.id })),
        })
      }
      await audit(ctx, 'UPDATE', 'InvestmentPlan', plan.id, detail, txDb)
      return detail
    })
    void summary
    revalidatePath('/investment-plans')
    revalidatePath('/accounts')
    revalidatePath('/month-close')
    return { ok: true, data: { id: data.id } }
  } catch (e) {
    return fail(e)
  }
}

export async function endInvestmentPlan(id: string): Promise<ActionResult> {
  try {
    const ctx = await requireWrite()
    await auditedTransaction(prisma, ctx.familyId, async (txDb) => {
      const plan = await txDb.investmentPlan.findFirst({ where: { id, familyId: ctx.familyId } })
      if (!plan) throw new Error('定投计划不存在')
      if (plan.status === 'ENDED') return
      const endedAt = new Date()
      await txDb.investmentPlan.update({
        where: { id },
        data: { status: 'ENDED', endedAt },
      })
      await audit(ctx, 'UPDATE', 'InvestmentPlan', id, `${plan.name} · 结束计划`, txDb)
    })
    revalidatePath('/investment-plans')
    return { ok: true }
  } catch (e) {
    return fail(e)
  }
}

/** 同日核对：已买入才写账本；未买入只保存可撤销的计划层证据。 */
export async function recordInvestmentPlanBuys(input: unknown): Promise<ActionResult<{ count: number; noBuyCount: number }>> {
  try {
    const ctx = await requireWrite()
    const data = investmentPlanBuysInputSchema.parse(input)
    const today = dateKeyAt(new Date())
    const result = await auditedTransaction(prisma, ctx.familyId, async (txDb) => {
      let affectedSinceMs = Infinity
      for (const buy of data.buys) {
        const occurredAt = new Date(`${buy.date}T12:00:00+08:00`)
        const navDate = new Date(`${buy.navDate}T12:00:00+08:00`)
        if (dateKeyAt(occurredAt) !== buy.date || dateKeyAt(navDate) !== buy.navDate) {
          throw new Error('申购日期或成交净值日无效')
        }
        if (buy.date > today) throw new Error('未来计划节点不能录为已发生申购')
        if (buy.navDate < buy.date || navDate.getTime() - occurredAt.getTime() > 7 * 86400000) {
          throw new Error('成交净值日需在申购日之后七天内，请核对平台记录')
        }
        const plan = await txDb.investmentPlan.findFirst({
          where: { id: buy.planId, familyId: ctx.familyId },
          include: { account: true, assets: { include: { asset: true } } },
        })
        if (!plan || !plan.accountId || !plan.account || plan.assets.length !== 1) {
          throw new Error('快速录入只支持已限定账户且关联单只基金的计划')
        }
        const asset = plan.assets[0].asset
        if (asset.cls !== 'FUND' || asset.currency !== plan.currency || plan.account.currency !== asset.currency) {
          throw new Error('计划基金与交易账户不匹配')
        }
        const scheduled = scheduledDatesInMonth(buy.date.slice(0, 7), {
          id: plan.id,
          name: plan.name,
          amount: Number(plan.amount),
          currency: plan.currency,
          cadence: plan.cadence,
          scheduleDay: plan.scheduleDay,
          startDate: plan.startDate,
          endDate: plan.endDate,
          status: plan.status,
          endedAt: plan.endedAt,
          accountId: plan.accountId,
          assetIds: [asset.id],
        }).some((date) => dateKeyAt(date) === buy.date)
        if (!scheduled) throw new Error(`${plan.name} 在 ${buy.date} 没有有效计划节点`)
        const dayStart = new Date(`${buy.date}T00:00:00+08:00`)
        const dayEnd = new Date(dayStart.getTime() + 86400000)
        const existing = await txDb.transaction.findFirst({
          where: {
            familyId: ctx.familyId,
            accountId: plan.accountId,
            assetId: asset.id,
            type: 'BUY',
            voidedAt: null,
            occurredAt: { gte: dayStart, lt: dayEnd },
          },
        })
        if (existing) throw new Error(`${plan.account.name} · ${asset.name} 在 ${buy.date} 已有有效买入流水，未重复录入`)
        const txData = txInputSchema.parse({
          accountId: plan.accountId,
          assetId: asset.id,
          type: 'BUY',
          quantity: null,
          price: null,
          amount: buy.amount,
          fee: buy.fee,
          occurredAt,
          navDate,
          navSource: 'PENDING',
          note: '定投管理快速录入 · 实际申购由用户核对；份额待确认',
          settleCash: true,
        })
        await createTransactionRecord(txDb, ctx, txData)
        affectedSinceMs = Math.min(affectedSinceMs, occurredAt.getTime())
      }
      for (const item of data.noBuy) {
        const scheduledDate = new Date(`${item.date}T12:00:00+08:00`)
        if (dateKeyAt(scheduledDate) !== item.date || item.date > today) {
          throw new Error('未来或无效的计划日不能确认未买入')
        }
        const plan = await txDb.investmentPlan.findFirst({
          where: { id: item.planId, familyId: ctx.familyId },
          include: { account: true, assets: { include: { asset: true } } },
        })
        if (!plan || !plan.accountId || !plan.account || plan.assets.length !== 1) {
          throw new Error('未买入确认只支持已限定账户且关联单只基金的计划')
        }
        const asset = plan.assets[0].asset
        if (asset.cls !== 'FUND' || asset.currency !== plan.currency || plan.account.currency !== asset.currency) {
          throw new Error('计划基金与交易账户不匹配')
        }
        const scheduled = scheduledDatesInMonth(item.date.slice(0, 7), {
          id: plan.id,
          name: plan.name,
          amount: Number(plan.amount),
          currency: plan.currency,
          cadence: plan.cadence,
          scheduleDay: plan.scheduleDay,
          startDate: plan.startDate,
          endDate: plan.endDate,
          status: plan.status,
          endedAt: plan.endedAt,
          accountId: plan.accountId,
          assetIds: [asset.id],
        }).some((date) => dateKeyAt(date) === item.date)
        if (!scheduled) throw new Error(`${plan.name} 在 ${item.date} 没有有效计划节点`)
        const dayStart = new Date(`${item.date}T00:00:00+08:00`)
        const existingBuy = await txDb.transaction.findFirst({
          where: {
            familyId: ctx.familyId,
            accountId: plan.accountId,
            assetId: asset.id,
            type: 'BUY',
            voidedAt: null,
            occurredAt: { gte: dayStart, lt: new Date(dayStart.getTime() + 86400000) },
          },
        })
        if (existingBuy) throw new Error(`${plan.account.name} · ${asset.name} 在 ${item.date} 已有有效买入，不能确认未买入`)
        const existingReview = await txDb.investmentPlanDayReview.findUnique({
          where: { planId_scheduledDate: { planId: plan.id, scheduledDate } },
        })
        if (existingReview && !existingReview.revokedAt) {
          throw new Error(`${plan.name} 在 ${item.date} 已确认未买入，无需重复提交`)
        }
        const review = existingReview
          ? await txDb.investmentPlanDayReview.update({
            where: { id: existingReview.id },
            data: { reviewedAt: new Date(), revokedAt: null },
          })
          : await txDb.investmentPlanDayReview.create({
            data: { familyId: ctx.familyId, planId: plan.id, scheduledDate },
          })
        await audit(ctx, existingReview ? 'UPDATE' : 'CREATE', 'InvestmentPlanDayReview', review.id, `${plan.name} · ${item.date} · 已核对未买入`, txDb)
      }
      return {
        count: data.buys.length,
        noBuyCount: data.noBuy.length,
        affectedSince: Number.isFinite(affectedSinceMs) ? new Date(affectedSinceMs) : null,
      }
    }, { timeout: 60000 })
    const warning = result.affectedSince ? await refresh(ctx, result.affectedSince) : undefined
    revalidatePath('/investment-plans')
    revalidatePath('/transactions')
    revalidatePath('/fund-confirmations')
    revalidatePath('/health')
    revalidatePath('/accounts')
    revalidatePath('/month-close')
    revalidatePath('/review')
    return { ok: true, data: { count: result.count, noBuyCount: result.noBuyCount }, warning }
  } catch (e) {
    return fail(e)
  }
}

/**
 * 区间未买：一次确认连续日期区间内没有执行，只写可撤销的计划层证据。
 * 与逐日核对同一口径（ADR-026）：不改现金、持仓、收益、计划额；已有有效 BUY 或已核对的节点跳过并如实报告。
 */
export async function recordInvestmentPlanNoBuyWindow(
  input: unknown,
): Promise<ActionResult<{ count: number; created: number; refreshed: number; skipped: number }>> {
  try {
    const ctx = await requireWrite()
    const data = investmentPlanNoBuyWindowSchema.parse(input)
    const today = dateKeyAt(new Date())
    if (data.to > today) throw new Error('未到期的计划日不能确认未买入')

    const result = await auditedTransaction(prisma, ctx.familyId, async (txDb) => {
      const plans = await txDb.investmentPlan.findMany({
        where: { id: { in: data.planIds }, familyId: ctx.familyId },
        include: { assets: { include: { asset: true } } },
      })
      if (plans.length !== data.planIds.length) throw new Error('部分计划不存在或不属于当前家庭')

      let created = 0
      let refreshed = 0
      let skipped = 0
      for (const plan of plans) {
        const enginePlan = {
          id: plan.id,
          name: plan.name,
          amount: Number(plan.amount),
          currency: plan.currency,
          cadence: plan.cadence,
          scheduleDay: plan.scheduleDay,
          startDate: plan.startDate,
          endDate: plan.endDate,
          status: plan.status,
          endedAt: plan.endedAt,
          accountId: plan.accountId,
          assetIds: plan.assets.map((item) => item.assetId),
        }
        const dates = scheduledDatesInMonth(data.from.slice(0, 7), enginePlan)
          .filter((date) => dateKeyAt(date) >= data.from && dateKeyAt(date) <= data.to)
        for (const date of dates) {
          const dayKey = dateKeyAt(date)
          if (dayKey > today) { skipped++; continue }
          const scheduledDate = new Date(`${dayKey}T12:00:00+08:00`)
          const dayStart = new Date(`${dayKey}T00:00:00+08:00`)
          const dayEnd = new Date(dayStart.getTime() + 86400000)
          // 账本已有有效买入（同一候选资产 + 计划限定账户）时不能标未买，如实跳过
          const existingBuy = await txDb.transaction.findFirst({
            where: {
              familyId: ctx.familyId,
              assetId: { in: plan.assets.map((item) => item.assetId) },
              ...(plan.accountId ? { accountId: plan.accountId } : {}),
              type: 'BUY',
              voidedAt: null,
              occurredAt: { gte: dayStart, lt: dayEnd },
            },
          })
          if (existingBuy) { skipped++; continue }
          const existingReview = await txDb.investmentPlanDayReview.findUnique({
            where: { planId_scheduledDate: { planId: plan.id, scheduledDate } },
          })
          if (existingReview && !existingReview.revokedAt) { skipped++; continue }
          const review = existingReview
            ? await txDb.investmentPlanDayReview.update({
              where: { id: existingReview.id },
              data: { reviewedAt: new Date(), revokedAt: null },
            })
            : await txDb.investmentPlanDayReview.create({
              data: { familyId: ctx.familyId, planId: plan.id, scheduledDate },
            })
          if (existingReview) refreshed++
          else created++
          await audit(ctx, existingReview ? 'UPDATE' : 'CREATE', 'InvestmentPlanDayReview', review.id, `${plan.name} · ${dayKey} · 区间确认未买入`, txDb)
        }
      }
      return { count: created + refreshed, created, refreshed, skipped }
    }, { timeout: 60000 })

    revalidatePath('/investment-plans')
    revalidatePath('/month-close')
    return { ok: true, data: result }
  } catch (e) {
    return fail(e)
  }
}

export async function revokeInvestmentPlanNoBuyReview(id: string): Promise<ActionResult> {
  try {
    const ctx = await requireWrite()
    await auditedTransaction(prisma, ctx.familyId, async (txDb) => {
      const review = await txDb.investmentPlanDayReview.findFirst({
        where: { id, familyId: ctx.familyId },
        include: { plan: true },
      })
      if (!review) throw new Error('未买入核对记录不存在')
      if (review.revokedAt) throw new Error('该未买入核对已撤销')
      await txDb.investmentPlanDayReview.update({ where: { id }, data: { revokedAt: new Date() } })
      await audit(ctx, 'UPDATE', 'InvestmentPlanDayReview', id, `${review.plan.name} · ${dateKeyAt(review.scheduledDate)} · 撤销未买入核对`, txDb)
    })
    revalidatePath('/investment-plans')
    revalidatePath('/month-close')
    return { ok: true }
  } catch (e) {
    return fail(e)
  }
}
