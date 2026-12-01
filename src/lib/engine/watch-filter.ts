import { parseHoldingSort, type HoldingSort } from './holding-sort'

export function parseWatchSort(value: string | undefined): HoldingSort {
  const sort = parseHoldingSort(value)
  if (sort === 'weight-asc') return 'value-asc'
  if (sort === 'weight-desc') return 'value-desc'
  if (sort.startsWith('changePct-') || sort.startsWith('unrealizedPnl-')) return 'value-desc'
  return sort
}

export interface WatchFilterValue {
  query: string
  portfolio: string | null
  onlyExcluded: boolean
}
