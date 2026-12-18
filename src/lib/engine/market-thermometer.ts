/**
 * 市场温度计与投前决策引擎（统一导出入口）：
 * 按职责拆分于 ./thermometer/*，保持所有纯函数与类型对外兼容。
 */
export * from './thermometer/discipline'
export * from './thermometer/holdings'
export * from './thermometer/macro-sentiment'
export * from './thermometer/allocation-matrix'
