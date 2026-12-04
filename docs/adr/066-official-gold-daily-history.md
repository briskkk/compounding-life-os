---
status: accepted
owner: project-maintainers
created_at: 2026-12-03
accepted_at: 2026-12-03
extends: ADR-053
---

# ADR-066：上金所官方行情作为 Au99.99 日线首选

## 背景

2026-12-03 生产数据库缺少 Au99.99 当日日线。网页启动命令强制指定了东财日线源，定时任务使用的 Docker 配置却未包含支持黄金历史的源。生产容器请求东财 Au99.99 日 K 时，同一连接出现 `UND_ERR_SOCKET`，而上金所每日行情可返回当日收盘价。

## 决策

- Au99.99 日线优先读取[上海黄金交易所每日行情](https://www.sge.com.cn/sjzx/quotation_daily_new)，按合约、交易日与收盘列提取。该页面覆盖 2024 年起的数据，东财继续作为日线备用及旧区间来源。
- 网页与收盘任务共用同一个 `MARKET_PROVIDER` 配置，避免定时任务遗漏黄金日线。显式设置旧链路的部署需要同步更新。
- 实时报价继续使用东财及新浪。日线保留官方来源 `SGE-DAILY`，沿用 `PriceBar` 和收盘落库规则，无数据库迁移。
