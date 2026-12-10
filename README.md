<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/brand/logo-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/brand/logo-light.svg" />
  <img alt="Compound Life · 复利生活" src="docs/brand/logo-light.svg" width="380" />
</picture>

<br />
<br />

**自托管的家庭财富操作系统**
<br />
以交易流水为唯一事实源，统一管理多账户资产负债、实时行情、组合复盘与长期财富目标。

<br />

[![CI](https://img.shields.io/github/actions/workflow/status/briskkk/compounding-life-os/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/briskkk/compounding-life-os/actions/workflows/ci.yml)
![Next.js 15](https://img.shields.io/badge/Next.js-15-18181B?style=flat-square&logo=nextdotjs&logoColor=white)
![React 19](https://img.shields.io/badge/React-19-18181B?style=flat-square&logo=react&logoColor=61DAFB)
![TypeScript](https://img.shields.io/badge/TypeScript-Strict-18181B?style=flat-square&logo=typescript&logoColor=3178C6)
![Prisma](https://img.shields.io/badge/Prisma-SQLite%20%2F%20PostgreSQL-18181B?style=flat-square&logo=prisma&logoColor=white)
[![License: MIT](https://img.shields.io/badge/License-MIT-B6832D?style=flat-square)](LICENSE)

<br />

[核心能力](#-核心能力) · [界面预览](#-界面预览) · [设计原则](#-为什么是-compound-life) · [系统架构](#-系统架构) · [快速开始](#-快速开始) · [部署与运维](#-部署与运维) · [项目文档](#-项目文档)

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/overview.jpg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/overview-light.jpg" />
  <img alt="Compound Life 家庭资产总览" src="docs/screenshots/overview-light.jpg" width="100%" />
</picture>

<sub>演示数据预览 · 原生支持浅色与深色双主题，桌面端与移动端浏览器均已适配</sub>

</div>

<br />

---

## ✨ 核心能力

Compound Life 不是普通收支记账软件，也不是券商交易终端。它专注把分散在银行、券商、基金平台与房产中的家庭资产，转化为**可追溯、可解释、可长期复盘**的财富视图。

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>📒 账本驱动，零黑盒</h3>
      所有持仓份额、移动平均成本、已实现/未实现盈亏与历史快照，全部由交易流水确定性重放推导。支持 CSV 预检导入、冲正不删历史与现金结算联动。
    </td>
    <td width="50%" valign="top">
      <h3>⚖️ 双口径财富视图</h3>
      严格区分<strong>家庭净资产</strong>（含房产、长期股权并扣负债）与<strong>可自由投资资产</strong>，避免低流动性资产污染投资组合收益率与配置判断。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>📈 多市场真实行情与基金校准</h3>
      直连 A 股、港股、美股、场外基金官方净值与盘中估算、上金所 <code>Au99.99</code> 及 ECB 历史汇率。行情缺失时保留缺口或按成本估值，绝不伪造价格。
    </td>
    <td width="50%" valign="top">
      <h3>🧭 四步复盘与专业绩效</h3>
      按市场交易日统计组合盈亏，提供 <strong>TWR / MWR / XIRR</strong>、最大回撤、夏普比率、多基准对比、收益日历、自定义组合热力图与标的归因下钻。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🎯 复利飞轮与退休压力测试</h3>
      基于账本真实资本与储蓄率测算目标达成时间、所需月投入与复利拐点；内置 P10/P50/P90 确定性蒙特卡洛与退休期不断供压力实验室。
    </td>
    <td width="50%" valign="top">
      <h3>🔐 数据主权与多家庭协作</h3>
      本地 SQLite 开箱即用，可平滑迁移至 PostgreSQL + 原生行级安全（RLS）。支持多家庭空间、角色权限（Owner / Admin / Viewer）、SHA-256 审计链与在线备份。
    </td>
  </tr>
</table>

---

## 🖼️ 界面预览

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/watch.jpg" alt="实时看盘" width="100%" />
      <br />
      <strong>实时看盘 · Watch</strong><br />
      <sub>中美主要指数走马灯、当日组合分时盈亏曲线、组合热力图与盈亏条形图切换，支持翻查任意历史交易日。</sub>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/positions.jpg" alt="持仓明细" width="100%" />
      <br />
      <strong>持仓明细 · Positions</strong><br />
      <sub>跨账户合并持仓，按自定义策略分组筛选，标注估值来源与在途资金，支持一键导出 UTF-8 CSV。</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/returns.jpg" alt="收益历史与基准对比" width="100%" />
      <br />
      <strong>收益历史 · Performance</strong><br />
      <sub>支持预设与自定义区间，时间加权 / 资金加权曲线同屏对比沪深 300、上证、创业板、科创 50 基准与收益日历。</sub>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/review.jpg" alt="四步周期复盘" width="100%" />
      <br />
      <strong>周期复盘 · Review</strong><br />
      <sub>围绕「结果 → 归因 → 行为 → 结论」四步工作台展开，串联月结中心、分组复盘、长期复盘与决策库。</sub>
    </td>
  </tr>
</table>

<div align="center">
  <img src="docs/screenshots/goals.jpg" alt="目标测算与复利飞轮" width="100%" />
  <br />
  <strong>目标测算与复利飞轮 · Goals &amp; Stress Lab</strong><br />
  <sub>展示累计本金与复利收益曲线、复利拐点年份、近 12 个月账本实投对比，以及退休期黑天鹅压力测试。</sub>
</div>

---

## 🧱 为什么是 Compound Life

| 原则 | 实现方式 |
| --- | --- |
| **账本是唯一事实源** | 不维护可手工改写的“当前余额表”。所有持仓、成本、可用份额、在途资金和财富快照均由交易流水回放生成。 |
| **财务记录只冲正不删除** | 错误录入通过冲正（Reversal）保留完整审计轨迹，并同步维护关联的现金结算腿。 |
| **盘中估算与官方净值隔离** | 场外基金的盘中估值与正式净值分表存储，估值误差自动校准，绝不覆盖官方净值历史。 |
| **计划与账本严格解耦** | 定投计划、配置目标与资金规划仅用于核对与偏离观察，不自动生成交易流水或修改账本。 |
| **不碰券商交易、不做黑盒荐股** | 纯只读分析与决策记录工作台，数据完全留在你自己的设备或服务器中。 |

---

## 🏗️ 系统架构

```mermaid
flowchart LR
  subgraph Input["数据输入"]
    TX["交易流水 / CSV 预检导入"]
    PLAN["定投核对 / 账户对账 / 目标"]
  end

  subgraph Market["多市场真实行情链"]
    Q["腾讯 / 新浪 / 东财 / Yahoo / 上金所 Au99.99"]
    FX["新浪实时汇率 + ECB 历史汇率"]
  end

  subgraph Core["确定性领域引擎 (src/lib/engine)"]
    LEDGER["账本重放 · 移动平均成本 · 在途派生"]
    PERF["TWR / MWR / XIRR · 风险与归因"]
    FIRE["复利投影 · 确定性蒙特卡洛"]
  end

  subgraph Store["存储与安全"]
    DB[("SQLite (Local-first) / PostgreSQL + RLS")]
    AUDIT["SHA-256 审计哈希链 · 在线备份"]
  end

  subgraph Surface["多端消费"]
    WEB["Next.js Web 家庭财富工作台"]
    API["REST API (Cookie / Bearer Token) · 独立 App / 桌面客户端"]
  end

  TX --> LEDGER
  PLAN --> LEDGER
  Q --> LEDGER
  FX --> LEDGER
  LEDGER --> PERF
  LEDGER --> FIRE
  LEDGER <--> DB
  DB --> AUDIT
  PERF --> WEB
  FIRE --> WEB
  PERF --> API
```

---

## 🚀 快速开始

需要 **Node.js 22+**，默认使用本地 **SQLite**，零外部依赖即可运行。

```bash
# 1. 克隆仓库并安装依赖
git clone https://github.com/briskkk/compounding-life-os.git
cd compounding-life-os
npm ci

# 2. 初始化数据库与空白家庭工作区（会创建 Owner 账号）
touch prisma/dev.db
npm run db:migrate
npm run db:init

# 3. 启动本地开发服务
npm run dev
```

打开 [http://localhost:3000](http://localhost:3000)，使用初始化时创建的 Owner 账号登录，即可创建账户、登记资产并录入或导入首笔交易流水。

> [!NOTE]
> `npm run db:init` 会清空现有业务数据并重新初始化空白工作区（执行前会自动备份）。已有真实数据时请跳过该步骤。

---

## 🐳 部署与运维

### Docker Compose 一键部署

```bash
docker compose -f deploy/docker-compose.yml up -d --build

# 仅在首次初始化空白工作区时执行
docker compose -f deploy/docker-compose.yml exec app npm run db:init
```

SQLite 数据库保存在持久化卷 `fwos-data` 中。你可以在界面「设置 → 数据」中一键备份，或执行 `npm run db:backup` 创建在线一致快照并复制到容器外异地留存。

<details>
<summary><strong>生产部署、PostgreSQL 迁移与环境变量</strong></summary>

- **云服务器与 HTTPS**：完整部署步骤见 [docs/deploy/tencent-cloud.md](docs/deploy/tencent-cloud.md) 与 [docs/deploy/dns-and-https.md](docs/deploy/dns-and-https.md)。
- **PostgreSQL + 行级安全（RLS）**：内置双 Schema 一致性门禁与迁移脚本（`scripts/migrate-to-postgres.ts`、`prisma/rls.sql`），详见 [ADR-007](docs/adr/007-local-first-database-strategy.md)。
- **环境变量**：复制 [.env.example](.env.example) 按需配置 `DATABASE_URL`、`BRAND_NAME`、`MARKET_PROVIDER` 等。

</details>

---

## 🛠️ 开发与验证

技术栈：**Next.js 15** · **React 19** · **Strict TypeScript** · **Tailwind CSS v4** · **Prisma 6** · **Recharts** · **Vitest** · **Playwright**

```bash
npm test                     # 运行 Vitest 单元测试与领域引擎校验
npm run build                # 生产构建与 TypeScript 严格类型检查
npm run test:e2e             # 准备隔离演示库、构建并运行全量 Playwright 端到端测试
npm run db:rehearse-postgres # 验证双 Schema 同步与 PostgreSQL RLS 契约
```

---

## 📚 项目文档

| 文档 | 内容说明 |
| --- | --- |
| [context/README.md](context/README.md) | 项目上下文入口与 AI 协作阅读顺序 |
| [context/CURRENT_STATE.md](context/CURRENT_STATE.md) | 当前版本能力清单与最新迭代记录 |
| [context/DECISIONS.md](context/DECISIONS.md) | 架构决策索引（ADR-001 至 ADR-066） |
| [context/CODEBASE_MAP.md](context/CODEBASE_MAP.md) | 路由、API、领域引擎与行情层代码地图 |
| [context/DOMAIN_MODEL.md](context/DOMAIN_MODEL.md) | 账本、双口径估值、TWR / XIRR 与在途资金口径定义 |
| [docs/design/DESIGN.md](docs/design/DESIGN.md) | Compound Life 视觉系统、语义色与响应式规范 |
| [docs/mobile-app/APP_PLAN.md](docs/mobile-app/APP_PLAN.md) | 独立移动端 App 接口与认证对接说明 |
| [docs/desktop/API.md](docs/desktop/API.md) | 桌面端轻量摘要与投资日报接口契约 |

---

## 📄 开源协议

本项目基于 [MIT License](LICENSE) 开源。
