import type { EngineState } from '@/lib/queries'
import { buildDesktopGlance } from '@/lib/engine/desktop-glance'
import { loadTradingDayInputs, selectTradingDay, type TradingDayInputs } from '@/lib/services/trading-day-performance'

/** 与看盘最新视图相同：selectTradingDay(inputs, null) 的 performanceBetween 日点。 */
export function desktopGlanceFromInputs(state: EngineState, now: Date, inputs: TradingDayInputs) {
  return buildDesktopGlance(state, now, selectTradingDay(inputs, null).report)
}

export async function loadDesktopGlance(state: EngineState, now = new Date()) {
  return desktopGlanceFromInputs(state, now, await loadTradingDayInputs(state, now))
}
