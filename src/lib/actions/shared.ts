// Server Actions 共享辅助：写权限闸门、统一错误映射、审计记录与快照刷新
import { revalidatePath } from 'next/cache'
import { ZodError } from 'zod'
import type { Prisma, PrismaClient } from '@prisma/client'
import { prisma } from '../db'
import type { FamilyCtx } from '../scoped'
import { getSessionOrThrow } from '../session'
import { describeZodError } from '../validation-message'
import { isUniqueViolation } from '../idempotency'
import { recordAudit } from '../audit'
import { rebuildSnapshotsForFamily } from '../services/transactions'

export type ActionResult<T = undefined> =
  | { ok: true; data?: T; warning?: string }
  | { ok: false; error: string; fieldErrors?: Record<string, string> }

export async function requireWrite(): Promise<FamilyCtx> {
  const ctx = await getSessionOrThrow()
  if (ctx.role === 'VIEWER') throw new Error('只读成员无权执行写操作')
  return ctx
}

export function fail(e: unknown): ActionResult<never> {
  // 校验失败不能把 ZodError 的 JSON 原文交给用户
  if (e instanceof ZodError) {
    const { text, fieldErrors } = describeZodError(e)
    return { ok: false, error: text, fieldErrors }
  }
  if (isUniqueViolation(e)) {
    return { ok: false, error: '记录已存在，请勿重复提交' }
  }
  const msg = e instanceof Error ? e.message : String(e)
  return { ok: false, error: msg }
}

export async function audit(
  ctx: FamilyCtx,
  action: string,
  entity: string,
  entityId?: string | null,
  detail?: string | null,
  base: PrismaClient | Prisma.TransactionClient = prisma,
) {
  await recordAudit(base, {
    familyId: ctx.familyId,
    actorId: ctx.memberId,
    actorName: ctx.memberName,
    action,
    entity,
    entityId,
    detail,
  })
}

export async function refresh(ctx: FamilyCtx, affectedSince?: Date): Promise<string | undefined> {
  const warning = await rebuildSnapshotsForFamily(prisma, ctx.familyId, affectedSince)
  revalidatePath('/')
  // 账本写入后必须同时失效流水页的客户端路由缓存，否则刷新可能被去重而留下已作废行
  revalidatePath('/transactions')
  return warning
}
