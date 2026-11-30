/** 上海黄金交易所 Au99.99，报价单位为人民币元/克。各别名共用这一条行情。 */
export const SGE_BENCHMARK_SYMBOL = 'AU9999'

const SGE_ALIASES = new Set(['AU9999', 'AU99.99', 'AU999'])

export function normalizeGoldSymbol(symbol: string): string {
  return symbol.trim().toUpperCase().replace(/\s+/g, '')
}

export function isSgeGoldSymbol(symbol: string): boolean {
  return SGE_ALIASES.has(normalizeGoldSymbol(symbol))
}

/**
 * 可交易黄金在持有克数时按上金所 Au99.99 计价。
 * `manual` 仍只描述估值来源：非交易所代码且保持手动估值的黄金（首饰、明显溢价）不接入这条行情。
 */
export function assetTracksGoldBenchmark(asset: { cls: string; symbol: string; manual: boolean }): boolean {
  return asset.cls === 'GOLD' && (!asset.manual || isSgeGoldSymbol(asset.symbol))
}

/** 有可靠克数才使用行情。只有手工总市值、没有克数时保持手工估值。 */
export function goldUsesMarketQuote(
  asset: { cls: string; symbol: string; manual: boolean },
  quantity: number,
): boolean {
  return assetTracksGoldBenchmark(asset) && Math.abs(quantity) > 1e-9
}

export function marketPriceSymbol(asset: { cls: string; symbol: string; manual: boolean }): string {
  return assetTracksGoldBenchmark(asset) ? SGE_BENCHMARK_SYMBOL : asset.symbol
}

/** 行情历史要读取的代码：跟踪 Au99.99 的黄金额外包含基准代码。 */
export function priceLookupSymbols(assets: { cls: string; symbol: string; manual: boolean }[]): string[] {
  const symbols = new Set<string>()
  for (const asset of assets) {
    if (asset.cls === 'CASH' || asset.cls === 'REAL_ESTATE') continue
    if (asset.manual && !assetTracksGoldBenchmark(asset)) continue
    symbols.add(asset.symbol)
    if (assetTracksGoldBenchmark(asset)) symbols.add(SGE_BENCHMARK_SYMBOL)
  }
  return [...symbols]
}

/** 把 Au99.99 日线挂到每一条跟踪该基准的黄金代码上，供按资产代码读取。 */
export function aliasGoldPrices<T>(
  map: Map<string, T>,
  assets: { cls: string; symbol: string; manual: boolean }[],
): Map<string, T> {
  const benchmark = map.get(SGE_BENCHMARK_SYMBOL)
  if (!benchmark) return map
  for (const asset of assets) {
    if (assetTracksGoldBenchmark(asset)) map.set(asset.symbol, benchmark)
  }
  return map
}
