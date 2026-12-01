---
status: accepted
owner: project-maintainers
created_at: 2026-12-01
accepted_at: 2026-12-01
supersedes: ADR-057 的指数名单数量与选取
---

# ADR-058：看盘走马灯的七个指数

- A 股依次为上证指数、沪深300、创业板指、科创50。
- 美股依次为标普500、纳斯达克100、费城半导体。
- 科创50沿用 A 股报价链，代码为 `sh000688`。费城半导体沿用 Yahoo Finance 指数报价，代码为 `^SOX`。
- 指数接口和走马灯共享名单，沿用 ADR-057 的暂停、继续及减少动态效果行为。无数据迁移。
