---
status: accepted
date: 2026-12-03
supersedes: ADR-045 的当日损益来源条款；ADR-054 中桌面 glance 继续沿用旧当日盈亏契约的句子
---

# ADR-065：桌面当日盈亏与看盘使用同一市场交易日

菜单栏 `GET /api/desktop/glance` 的 `dayPnl` 曾走 `observeLivePortfolio`：北京归属日、现价相对昨收。看盘顶部「组合当日盈亏」已经改为 `selectTradingDay` → `tradingDayPortfolio` / `performanceBetween`。同一组合因此会出现两套金额、百分比和覆盖。

1. glance 的 `dayPnl`、`dayPct`、`coveragePct` 和 `asOfDate` 改为看盘最新视图的同一交易日点。`dayPct` 仍是百分数（`1` = `1%`），基准是该点的 `returnBaseNetWorth`。`asOfDate` 是市场交易日，不是北京归属日。`coveragePct` 是该点的 `valuationCoverage`。状态跟随看盘估值状态。
2. 投资日报的 `pnl`、`pct` 和 `valuation` 复用这份汇总。正收益榜和分时仍按报价场次；分时末点对不上交易日汇总时不返回曲线。日报的 `date` 仍是北京当天。
3. 看盘页面不改回 `observeLivePortfolio`。账户、对账和创作者快照沿用各自既有口径。字段名不变，无 schema、环境变量或账本写入。

回滚这段读模型即可恢复旧的北京归属日摘要。客户端若把 `asOfDate` 当成北京今天，或把 `coveragePct` 当成昨收覆盖，需要按 [桌面 API](../desktop/API.md) 调整展示。
