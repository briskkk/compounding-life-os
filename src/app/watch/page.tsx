import { getSession } from '@/lib/session'
import { prisma } from '@/lib/db'
import { SetupScreen } from '@/components/ui/ui'
import { WatchClient } from '@/components/watch/watch-client'
import { parseWatchSort } from '@/lib/engine/watch-filter'
import { loadWatchData } from '@/lib/services/watch-data'
import { parsePreferences } from '@/lib/preferences'
import { normalizeQdiiConfig } from '@/lib/engine/qdii-premium'
import { loadWatchQdiiBadges } from '@/lib/market/qdii-premium-data'
import './market-index-board.css'

export const dynamic = 'force-dynamic'

export default async function WatchPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string | string[]; sort?: string; q?: string; portfolio?: string; excl?: string }>
}) {
  const [ctx, sp] = await Promise.all([getSession(), searchParams])
  if (!ctx) return <SetupScreen />
  const [{ holdings, report, groupReturns, today, dates, staticRows, staticValueCny, staticInvestableValueCny }, userRow] = await Promise.all([
    loadWatchData(ctx, sp.date),
    ctx.userId
      ? prisma.user.findUnique({ where: { id: ctx.userId }, select: { preferences: true } })
      : Promise.resolve(null),
  ])
  const customWatchlist = normalizeQdiiConfig(parsePreferences(userRow?.preferences ?? null).qdiiPremium).customWatchlist
  const qdiiBadges = !sp.date
    ? await loadWatchQdiiBadges(holdings.map((h) => h.symbol), customWatchlist)
    : {}

  return (
    <WatchClient
      holdings={holdings}
      report={report}
      groupReturns={groupReturns}
      loadedDay={today}
      dates={dates}
      staticValueCny={staticValueCny}
      staticInvestableValueCny={staticInvestableValueCny}
      staticRows={staticRows}
      qdiiBadges={qdiiBadges}
      initialSort={parseWatchSort(sp.sort)}
      initialQuery={sp.q ?? ''}
      initialPortfolio={typeof sp.portfolio === 'string' ? sp.portfolio : null}
      initialOnlyExcluded={sp.excl === '1'}
    />
  )
}
