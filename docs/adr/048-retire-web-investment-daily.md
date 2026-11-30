---
status: accepted
owner: project-maintainers
created_at: 2026-11-30
accepted_at: 2026-11-30
supersedes: 网页投资日报及其看盘入口
---

# ADR-048：投资日报由客户端提供

- 客户端已经提供日报，Web 移除看盘和页面搜索的日报入口，以及预览、计算和导图代码。旧链接 `/watch/daily` 跳转至普通看盘。
- 桌面客户端的 `/api/desktop/daily-report`、`/api/desktop/daily-report-snapshot` 和创作者快照继续提供现有只读契约，复用账本、行情及家庭权限边界。
