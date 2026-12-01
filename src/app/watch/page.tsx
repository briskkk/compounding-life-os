import { getSession } from '@/lib/session'
import { SetupScreen } from '@/components/ui'
import { WatchClient } from '@/components/watch-client'
import { parseWatchSort } from '@/lib/engine/watch-filter'
import { dateKeyAt } from '@/lib/engine/watch-market'
import { loadWatchData } from '@/lib/services/watch-data'
import './market-index-board.css'

export const dynamic = 'force-dynamic'

export default async function WatchPage({
  searchParams,
}: {
  searchParams: Promise<{ sort?: string; q?: string; portfolio?: string; excl?: string }>
}) {
  const [ctx, sp] = await Promise.all([getSession(), searchParams])
  if (!ctx) return <SetupScreen />
  const { holdings, report, groupReturns, now, staticRows, staticValueCny, staticInvestableValueCny } = await loadWatchData(ctx)

  return (
    <WatchClient
      holdings={holdings}
      report={report}
      groupReturns={groupReturns}
      loadedDay={dateKeyAt(now)}
      staticValueCny={staticValueCny}
      staticInvestableValueCny={staticInvestableValueCny}
      staticRows={staticRows}
      initialSort={parseWatchSort(sp.sort)}
      initialQuery={sp.q ?? ''}
      initialPortfolio={typeof sp.portfolio === 'string' ? sp.portfolio : null}
      initialOnlyExcluded={sp.excl === '1'}
    />
  )
}
