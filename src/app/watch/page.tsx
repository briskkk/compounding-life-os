import { getSession } from '@/lib/session'
import { SetupScreen } from '@/components/ui/ui'
import { WatchClient } from '@/components/watch/watch-client'
import { parseWatchSort } from '@/lib/engine/watch-filter'
import { loadWatchData } from '@/lib/services/watch-data'
import './market-index-board.css'

export const dynamic = 'force-dynamic'

export default async function WatchPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string | string[]; sort?: string; q?: string; portfolio?: string; excl?: string }>
}) {
  const [ctx, sp] = await Promise.all([getSession(), searchParams])
  if (!ctx) return <SetupScreen />
  const { holdings, report, groupReturns, today, dates, staticRows, staticValueCny, staticInvestableValueCny } = await loadWatchData(ctx, sp.date)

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
      initialSort={parseWatchSort(sp.sort)}
      initialQuery={sp.q ?? ''}
      initialPortfolio={typeof sp.portfolio === 'string' ? sp.portfolio : null}
      initialOnlyExcluded={sp.excl === '1'}
    />
  )
}
