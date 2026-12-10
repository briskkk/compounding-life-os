import type { Metadata } from 'next'
import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import '@fontsource-variable/inter'
import '@fontsource-variable/noto-sans-sc'
import '@fontsource/jetbrains-mono/400.css'
import '@fontsource/jetbrains-mono/500.css'
import '@fontsource/jetbrains-mono/600.css'
import '../styles/globals.css'
import '../styles/themes.css'
import '../styles/governance-workspace.css'
import '../styles/decisions.css'
import '../styles/product-information.css'
import '../styles/compound-workspace.css'
import '../styles/obsidian-instrument.css'
import '../styles/mobile-workspace.css'
import { prisma } from '@/lib/db'
import { scopedDb } from '@/lib/scoped'
import { getSession, hasSession } from '@/lib/session'
import { BRAND_NAME, BRAND_NAME_EN } from '@/lib/brand'
import type { FamilyOption } from '@/components/layout/family-switcher'
import { providerLabel } from '@/lib/market'
import { marketChainLabel } from '@/lib/valuation-source'
import { AppShell } from '@/components/layout/app-shell'

export const metadata: Metadata = {
  title: BRAND_NAME_EN === BRAND_NAME ? BRAND_NAME : `${BRAND_NAME_EN} · ${BRAND_NAME}`,
  description: '家庭资产、投资表现与目标管理',
}

export const dynamic = 'force-dynamic'

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const theme = (await cookies()).get('portfolio-theme')?.value === 'light' ? 'light' : 'dark'
  const ctx = await getSession()
  // cookie 存在但会话失效（过期/被删除）时兜底重定向登录页（middleware 只做存在性检查）
  if (!ctx) {
    const h = await headers()
    const pathname = h.get('x-pathname')
    if (pathname && pathname !== '/login') {
      // 有效会话但未加入任何家庭 → 引导加入/创建家庭
      const session = await hasSession()
      if (session && pathname !== '/onboarding') redirect('/onboarding')
      else if (!session) redirect('/login')
    }
  }
  const [family, userWithFamilies, searchAssets, searchAccounts] = ctx
    ? await Promise.all([
        prisma.familySpace.findUnique({ where: { id: ctx.familyId } }),
        ctx.userId
          ? prisma.user.findUnique({
              where: { id: ctx.userId },
              include: { members: { include: { family: true } } },
            })
          : Promise.resolve(null),
        scopedDb(prisma, ctx).asset.findMany({
          where: { cls: { not: 'CASH' } },
          select: { id: true, symbol: true, name: true },
          orderBy: { name: 'asc' },
          take: 200,
        }),
        scopedDb(prisma, ctx).account.findMany({
          select: { id: true, name: true, currency: true },
          orderBy: { createdAt: 'asc' },
          take: 80,
        }),
      ])
    : [null, null, [], []]
  const myFamilies: FamilyOption[] = userWithFamilies?.members.map((m) => ({
    id: m.familyId,
    name: m.family.name,
    role: m.role,
  })) ?? []

  const today = new Date()
  const dateStr = today.toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' })
  const marketChain = marketChainLabel(providerLabel())

  return (
    <html lang="zh-CN" data-theme={theme}>
      <body>
        <AppShell
          initialTheme={theme}
          authenticated={Boolean(ctx)}
          brandName={BRAND_NAME}
          brandNameEn={BRAND_NAME_EN}
          familyName={family?.name}
          dateLabel={dateStr}
          marketWarning={marketChain.tone === 'down' ? null : marketChain.label}
          marketDescription={marketChain.description}
          memberName={ctx?.memberName}
          role={ctx?.role}
          families={myFamilies}
          currentFamilyId={ctx?.familyId}
          canWrite={Boolean(ctx && ctx.role !== 'VIEWER')}
          searchAssets={searchAssets}
          searchAccounts={searchAccounts}
        >
          {children}
        </AppShell>
      </body>
    </html>
  )
}
