'use server'

import { revalidatePath } from 'next/cache'
import { prisma } from '../db'
import { scopedDb } from '../scoped'
import { getSessionOrThrow } from '../session'
import { auditedTransaction } from '../audit'
import {
  goalInputSchema,
  goalScenarioPreviewSchema,
  goalScenarioSchema,
  goalUpdateSchema,
  savingsEntryInputSchema,
} from '../schemas'
import { projectFireGoal } from '../engine/projection'
import type { ClassWeights } from '../engine/covariance'
import { loadEngineState } from '../queries'
import { audit, fail, requireWrite, type ActionResult } from './shared'

// ---------- 目标测算 ----------

export async function createGoal(input: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    const ctx = await requireWrite()
    const data = goalInputSchema.parse(input)
    // 支出反推模式：FIRE Number = 需要由组合承担的年度支出 / 安全提取率。
    const targetAmount = data.mode === 'STREAM'
      ? Math.max(0, data.annualSpend - data.retirementIncome) / data.withdrawalRate
      : data.targetAmount
    const goal = await auditedTransaction(prisma, ctx.familyId, async (txDb) => {
      const created = await txDb.goal.create({ data: { ...data, targetAmount, familyId: ctx.familyId } })
      await audit(ctx, 'CREATE', 'Goal', created.id, `${data.name} ${data.targetAmount}`, txDb)
      return created
    })
    revalidatePath('/goals')
    revalidatePath('/')
    return { ok: true, data: { id: goal.id } }
  } catch (e) {
    return fail(e)
  }
}

export async function updateGoal(id: string, input: unknown): Promise<ActionResult> {
  try {
    const ctx = await requireWrite()
    const data = goalUpdateSchema.parse(input)
    const patch: Record<string, unknown> = { ...data }
    if (
      data.mode === 'STREAM'
      && data.annualSpend != null
      && data.retirementIncome != null
      && data.withdrawalRate != null
    ) {
      patch.targetAmount = Math.max(0, data.annualSpend - data.retirementIncome) / data.withdrawalRate
    }
    await auditedTransaction(prisma, ctx.familyId, async (txDb) => {
      const updated = await txDb.goal.updateMany({ where: { id, familyId: ctx.familyId }, data: patch })
      if (updated.count === 0) throw new Error('目标不存在或不属于当前家庭')
      await audit(ctx, 'UPDATE', 'Goal', id, JSON.stringify(data), txDb)
    })
    revalidatePath('/goals')
    revalidatePath('/')
    return { ok: true }
  } catch (e) {
    return fail(e)
  }
}

export async function deleteGoal(id: string): Promise<ActionResult> {
  try {
    const ctx = await requireWrite()
    await auditedTransaction(prisma, ctx.familyId, async (txDb) => {
      const deleted = await txDb.goal.deleteMany({ where: { id, familyId: ctx.familyId } })
      if (deleted.count === 0) throw new Error('目标不存在或不属于当前家庭')
      await audit(ctx, 'DELETE', 'Goal', id, null, txDb)
    })
    revalidatePath('/goals')
    revalidatePath('/')
    return { ok: true }
  } catch (e) {
    return fail(e)
  }
}

export async function applyGoalScenario(id: string, input: unknown): Promise<ActionResult> {
  try {
    const ctx = await requireWrite()
    const data = goalScenarioSchema.parse(input)
    await auditedTransaction(prisma, ctx.familyId, async (txDb) => {
      const goal = await txDb.goal.findFirst({ where: { id, familyId: ctx.familyId } })
      if (!goal) throw new Error('目标不存在或不属于当前家庭')
      const targetDate = new Date(goal.targetDate)
      targetDate.setUTCMonth(targetDate.getUTCMonth() + data.delayMonths)
      const targetAmount = goal.mode === 'LUMP_SUM'
        ? Number(goal.targetAmount) * (1 - data.targetReduction)
        : Number(goal.targetAmount)
      await txDb.goal.updateMany({
        where: { id, familyId: ctx.familyId },
        data: {
          monthlyContribution: data.monthlyContribution,
          targetDate,
          targetAmount,
        },
      })
      await audit(
        ctx,
        'UPDATE',
        'Goal',
        id,
        `情景方案：月投入 ${data.monthlyContribution}，延后 ${data.delayMonths} 月，目标调整 ${(data.targetReduction * 100).toFixed(0)}%`,
        txDb,
      )
    })
    revalidatePath('/goals')
    revalidatePath('/')
    return { ok: true }
  } catch (e) {
    return fail(e)
  }
}

function canonicalSavingsPeriod(periodType: 'WEEK' | 'MONTH', value: Date): Date {
  const date = new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()))
  if (periodType === 'MONTH') return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1))
  const daysSinceMonday = (date.getUTCDay() + 6) % 7
  date.setUTCDate(date.getUTCDate() - daysSinceMonday)
  return date
}

/**
 * 目标临时试算：不写库、不取行情，直接用与页面同源的引擎输入重算候选方案。
 * 这样“预览值”与“应用后的引擎值”必然一致，不会出现两套模型两个答案。
 */
export async function previewGoalScenario(input: unknown): Promise<ActionResult<{
  accumulationSuccessProb: number
  projectedMedian: number
  fireNumberAtRetirement: number
  fundedRatio: number
  requiredMonthly: number
  estimatedFireMonths: number | null
}>> {
  try {
    await getSessionOrThrow()
    const data = goalScenarioPreviewSchema.parse(input)
    const projection = projectFireGoal({
      ...data.base,
      portfolioWeights: data.base.portfolioWeights as ClassWeights | undefined,
      monthlyContribution: data.monthlyContribution,
      monthsToRetirement: data.base.monthsToRetirement + data.delayMonths,
    })
    return {
      ok: true,
      data: {
        accumulationSuccessProb: projection.accumulationSuccessProb,
        projectedMedian: projection.projectedMedian,
        fireNumberAtRetirement: projection.fireNumberAtRetirement,
        fundedRatio: projection.fundedRatio,
        requiredMonthly: projection.requiredMonthly,
        estimatedFireMonths: projection.estimatedFireMonths,
      },
    }
  } catch (e) {
    return fail(e)
  }
}

export async function upsertSavingsEntry(input: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    const ctx = await requireWrite()
    const data = savingsEntryInputSchema.parse(input)
    const periodStart = canonicalSavingsPeriod(data.periodType, data.periodStart)
    const entry = await auditedTransaction(prisma, ctx.familyId, async (txDb) => {
      const saved = await txDb.savingsEntry.upsert({
        where: {
          familyId_periodType_periodStart: {
            familyId: ctx.familyId,
            periodType: data.periodType,
            periodStart,
          },
        },
        create: { ...data, periodStart, familyId: ctx.familyId },
        update: {
          income: data.income,
          spending: data.spending,
          savedAmount: data.savedAmount,
          note: data.note,
        },
      })
      await audit(
        ctx,
        'UPSERT',
        'SavingsEntry',
        saved.id,
        `${data.periodType} ${periodStart.toISOString().slice(0, 10)} 收入 ${data.income} 消费 ${data.spending} 储蓄 ${data.savedAmount}`,
        txDb,
      )
      return saved
    })
    revalidatePath('/goals')
    revalidatePath('/')
    return { ok: true, data: { id: entry.id } }
  } catch (e) {
    return fail(e)
  }
}
