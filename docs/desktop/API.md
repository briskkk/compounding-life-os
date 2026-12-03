# CLO Desk 服务端契约

更新于 2026-12-03。三个接口均为动态 GET，所有响应（包括 401/500）带
`Cache-Control: private, no-store` 和 `Vary: Cookie, Authorization`。

## 身份与家庭

只接受已有 `fw_session` Cookie 或 `Authorization: Bearer <session token>`。
Cookie 优先；令牌须对应未过期且仍有当前家庭成员身份的服务端 Session。
匿名、错误、过期、成员被撤销、全局 `PORTFOLIO_API_KEY` 均返回
`401 {"ok":false,"error":"User session required"}`，不受全局 Key 配置影响。

成功响应均包含 `scope: {userId: string, familyId: string, familyName?: string}`。
scope、账本与待办都来自同一次会话解析出的家庭，不接收 URL/请求头的家庭覆盖。
每次轮询核对 scope，切换/注销后丢弃旧家庭的在途响应与缓存；客户端仍需处理请求竞态。
VIEWER 可读。

## GET /api/desktop/glance

```ts
{
  ok: true,
  scope: { userId: string, familyId: string, familyName?: string },
  netWorth: {
    netWorth: number,
    investable: number,
    dayPnl: number | null,
    dayPct: number | null,
  },
  valuation: {
    asOfDate: string | null,
    quoteAsOf: string | null,
    syncedAt: string,
    status: 'LIVE' | 'ESTIMATED' | 'SETTLED' | 'PARTIAL' | 'UNAVAILABLE',
    coveragePct: number | null,
  },
}
```

- 金额为 CNY。净资产、可投资资产直接使用 Web `loadEngineState`，含申购/赎回在途，净资产扣负债。
- `dayPnl` 与 `dayPct` 使用看盘顶部「组合当日盈亏」同一计算：`loadTradingDayInputs` → `selectTradingDay(inputs, null)` → `tradingDayPortfolio` / `performanceBetween`。`dayPnl` 是该点的 `dailyAmount`（分位四舍五入）。没有收益观察时为 null，不把上一个没有收益观察的日子补成 0；观察日涨跌为 0 时返回 0。
- `dayPct` 单位仍是百分数（`1` = `1%`），等于看盘 `dailyPct × 100`。比较基准是 `performanceBetween` 的 `returnBaseNetWorth`（上一笔收益观察的可投资资产，资金流按该函数计入），不是「当前市值减当日盈亏」，也不是北京归属日的昨收基准。基准非正时为 null。不要拿它和 mobile summary 的百分比比较。
- `coveragePct` 为 0–100，等于该交易日点的 `valuationCoverage × 100`：分子是估值日落在该市场交易日的行情市值，分母是纳入估值的行情市值。看盘把这个比例四舍五入后写成「部分估值 N%」或「当日行情覆盖 N%」。它不是「有昨收的持仓占行情市值的比例」。已确认休市可以让覆盖低于 100，同时状态仍是 `LIVE` 或 `SETTLED`。分母为零时为 null。
- `asOfDate` 是这笔收益的市场交易日 `YYYY-MM-DD`，与看盘标题上的日期相同。美股用美东场次日，不写成 ADR-027 的北京归属日。没有收益观察时为 null。周末或休市若最近一个收益观察日更早，这里是那一天，而不是北京今天，盈亏也不再被清空。
- `quoteAsOf` 是 `tradingDate` 等于 `asOfDate` 的当前报价里，最早一个可证明的数据时间，ISO UTC。该交易日上只要有一笔报价无法证明时点，就整列返回 null。UNKNOWN、模型/新浪估算、模拟、无效或未来时间不能用作行情时间。它不决定交易日，也不会为了补时间去拉行情。
- `syncedAt` 为摘要组装完成的服务端 ISO 时间，仅代表此响应同步时点，不是行情时间。

状态跟随看盘该点的估值状态，不表示全部家庭资产已结算：

| 状态 | 证据 |
| --- | --- |
| UNAVAILABLE | 没有收益观察（空组合、只有资金流或休市、没有可计算的交易日） |
| PARTIAL | 看盘估值为部分估值：该交易日仍有待补的行情缺口 |
| SETTLED | 看盘估值为已结算。已确认休市造成的覆盖不足不单独改成 PARTIAL |
| LIVE | 看盘估值为实时。不再要求全部报价都在 15 分钟以内 |
| ESTIMATED | 有收益观察，但估值状态不是上面三类（例如旧的 LEGACY 点） |

实现读取现有引擎状态、家庭名称，以及看盘同一份交易日行情与汇率序列。不调用 mobile summary、账户明细、目标或 FIRE。不写账本，无 schema 或迁移。报价仍来自引擎已有读取，不为了填 `quoteAsOf` 额外请求行情。

## GET /api/desktop/daily-report

CLO Desk 投资日报的只读图片数据。

```ts
{
  ok: true,
  scope: { userId: string, familyId: string, familyName?: string },
  report: {
    date: string, // 北京当天 YYYY-MM-DD；盈亏所属交易日看 valuation.asOfDate
    pnl: number | null,
    pct: number | null, // 1 = 1%，与 glance 相同的市场交易日基准
    valuation: { /* 与 glance 的 valuation 相同 */ },
    leaders: Array<{ assetId: string, name: string, pnl: number, pct: number | null }>,
    remainingPnl: number | null,
    curve: Array<{ t: number, pnl: number }>, // t 为毫秒时间戳
    curveStatus: 'AVAILABLE' | 'UNAVAILABLE',
    operations: Array<{ name: string, side: 'BUY' | 'SELL', amount: number, pending: boolean }>,
    simulated: boolean,
  },
}
```

- 金额均为 CNY。`pnl`、`pct` 和 `valuation` 直接复用 glance 的市场交易日汇总，不另用 `observeLivePortfolio`。无收益观察时 pnl/pct 为 null，不补零或示例。`date` 仍是北京当天，和 `valuation.asOfDate` 不是同一天时，以 `asOfDate` 作为这笔盈亏的交易日。
- 正收益榜仍按报价场次的昨收盈亏取前五。`remainingPnl` 是交易日汇总减去已列出的正收益，因此同时包含未上榜持仓，以及榜单口径和交易日汇总之间的差额。
- 分时复用现有市场/基金分钟源和看盘曲线引擎，不持久化估值。仅匹配当前报价场次；末点必须与交易日汇总对上，对不上则空数组和 UNAVAILABLE。缺分钟成员的常量贡献沿用看盘语义，不能把图解释成全部资产的逐分钟实测。
- operations 为截至响应生成时刻、北京当天的有效 BUY/SELL，排除冲正、内部腿、关联结算腿；未知份额标 pending。不输出账户、份额、成本和操作时间。
- `simulated` 显示开发模拟源状态，客户端应标注模拟行情；新增字段向后兼容，旧客户端可忽略未知字段。正式接口不输出 demo。
- 身份、scope、VIEWER、401、缓存策略与其它桌面接口相同。

## GET /api/desktop/daily-report-snapshot

指定日期的日报计算输入，沿用同一用户会话、家庭范围与不可缓存响应。请求 `?date=YYYY-MM-DD`。资产场次提供起末份额、收盘与前收、`closed`、有效流水和可用分钟点 `{ t, price }`。时间为 epoch 毫秒，价格为原币。A 股、港股及美股分钟点取自相应交易所场次，场外基金取自已保存的盘中估值。上金所黄金分钟点取自 Au99.99 最近约五个真实场次。缺分钟证据的场次返回空序列，不补造价格。

```ts
snapshot: {
  date: string,
  syncedAt: string,
  capital: Array<{ amount: number, currency: string }>,
  assets: Array<{
    id: string,
    name: string,
    currency: string,
    us: boolean,
    fund: boolean,
    operations: Array<{ type: 'BUY' | 'SELL', amount: number, quantity: number | null, price: number | null, fee: number, pending: boolean, t: number, beijingDay: string, exchangeDay: string }>,
    sessions: Array<{
      day: string,
      startQty: number,
      endQty: number,
      close: number | null,
      previousClose: number | null,
      closed: boolean,
      unpricedEvent: boolean,
      trades: Array<{ type: string, amount: number, quantity: number | null, price: number | null, fee: number, pending: boolean, t: number }>,
      minutes: Array<{ t: number, price: number }>,
    }>,
  }>,
  rates: { CNY: 1, USD: number | null, HKD: number | null },
}
```

- `capital` 是期初现金，加上不使用行情的手工市值（首饰，以及只有总额、没有克数的黄金）。有克数且 `goldUsesMarketQuote` 为真的黄金即使 `manual` 仍为真，也不把手工总额放进 `capital`；客户端用场次的 `startQty × previousClose` 计这部分市值。
- 上述黄金进入 `assets` 的场次。收盘、前收和分钟点读取 `AU9999`，不读取资产自身的别名代码。当天买卖后又卖回零仍保留该场次。首饰和不使用行情的总额黄金不进入行情场次。
- `closed` 与看盘相同，使用 `tradingMarketClosed`：周末，以及已发布的交易所或上金所休市日为 true。它区分休市和缺少收盘价；已有真实收盘时仍返回该价格。
- 黄金夜市（含周五夜市到周一）的分钟点归入下一场交易日，与账本场次一致。

客户端选定场次后计算当日收益及分时。分时采用实际取得的分钟行情或采集的基金估值，标出参与持仓数和北京时间。日报汇总继续使用完整可计算范围的日价与账本。

## GET /api/desktop/tasks

成功契约新增 scope，其余保持原值：

```ts
{ ok: true, scope: { userId: string, familyId: string, familyName?: string }, totalCount: number, tasks: OverviewTask[] }
```

待办继续来自 `loadOverviewTasks` / `buildOverviewTasks`，可独立调用。
兼容变化：此前 tasks 接受全局只读 Key，本次统一要求真实会话。

## 会话复用

- `POST /api/auth/logout` + Bearer：删除对应服务端 Session，并清 Cookie；后续三个 GET 均 401。无会话时幂等返回 `{ok:true}`。
- `POST /api/family/switch` + Bearer + JSON `{familyId}`：只能切到此用户已有成员关系的家庭，成功 `{ok:true,familyId}`，越权 403；同一 token 后续响应反映新 scope，其他会话不切换。
- 两个 POST 已存在，本次无需另建会话接口。Cookie 与 Bearer 同时存在时遵循原有 Cookie 优先策略，原生轮询应只发送 Bearer。

## 联调

生产主入口：[https://huayanpei.com](https://huayanpei.com)。是否已上线必须以本次交付记录和部署后探测为准。
2026-11-27：日报接口已部署，真实 Cookie/Bearer 公网请求 200，匿名/撤销会话 401；[发布记录](../releases/2026-11-27-investment-daily.md)。
本机开发使用 `npm run dev -- --port 3000`，E2E 使用独立 3200，不复用生产数据库。

```sh
# SESSION_TOKEN 由现有登录获取；不要将令牌放入仓库或日志。
curl -sS -H "Authorization: Bearer $SESSION_TOKEN" https://huayanpei.com/api/desktop/glance
curl -sS -H "Authorization: Bearer $SESSION_TOKEN" https://huayanpei.com/api/desktop/tasks
```
