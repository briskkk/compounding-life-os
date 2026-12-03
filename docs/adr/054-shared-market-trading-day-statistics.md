---
status: accepted
owner: project-maintainers
created_at: 2026-12-01
accepted_at: 2026-12-01
supersedes: ADR-027、ADR-052 的投资收益日期和休市条款（见适用范围）
---

# ADR-054：投资收益统计共用市场交易日回放

收益明细与绩效 API 的后续对账规则见 [ADR-060](060-investment-return-reconciliation.md)。

## 适用范围

- 看盘组合盈亏、持仓贡献和分组热力图共用所选交易日。组合总额与分组贡献的差额单列。
- Web 投资总览、账户、收益历史、分组及周期复盘、长期复盘、资产历史、决策事件和标记使用市场交易日。长期复盘以已存正式日线与官方净值为证据，周期复盘可显示盘中和部分估值。单账户、看盘持仓贡献、持仓接口和持仓 CSV 共用所选交易日的资产盈亏，持仓 CSV 增列盈亏交易日。跨账户划转按当场估值中性处理。
- 手机收益日历、绩效及当前复盘接口标记 `dateBasis: market`，资产及手机总览的组合日盈亏附 `pnlAsOfDate` 与估值状态。字段原有金额精度、比率单位与鉴权规则继续适用。XIRR 保留真实现金流时刻，绩效接口以请求时点组合估值作为终值。
- 家庭净资产快照、账户实际收付、资金日历、月结和已保存复盘证据遵循原契约。创作者专用快照沿用既有契约。桌面 glance 与投资日报汇总的当日盈亏见 [ADR-065](065-desktop-glance-trading-day.md)。交易流水和账户历史金额不迁移。

## 归属与估值

- 美股以美东 D 日归期，A 股与港股按当地场次，场外基金按确认净值日。上金所 Au99.99 夜市归下一场，常规周五夜盘及周六凌晨归周一。在周一北京日期到来后，组合才纳入这一场。即时结算随主腿，延迟到账与独立出入金按实际收付日。
- 上金所沿用境内交易日表。美股按 NYSE 已发布的 2026–2028 日历，港股按 HKEX 已发布的 2025–2027 日历，含半日市。日历覆盖外的普通工作日保留估值缺口，已有后续报价不能作为休市证明。
- 场外基金的境外休市按产品估值条款与管理人公告核定，目前覆盖建信纳斯达克 100 的 2026 年公告日期、银华海外数字经济量化的 2026-11-26。按份额代码匹配，已有当日正式净值仍按净值日使用。网页收益日历的待更新列表只列仍需估值的缺口，周末无待估值虚线。
- 新行情日线在完整收盘后才以正式日线落库。既有日线由供应商重取覆盖，库中历史行没有写入时刻，无法反查初次写入是否在收盘之前。盘中或缺少部分估值的交易日保留对应状态。在没有收益观察的日期照常计入资金流，未观察到的资产变动在下一次可观测时纳入盈亏，保持日历、月度合计与区间曲线勾稽。
- 美股纯日期录入以美东中午作为账本占位时刻，CSV 查重兼容旧版 UTC 午夜。日期型成交在所在市场的同日已录入即可参与回放。原始成交时刻及旧版占位记录继续作为账本事实。

## 兼容与回滚

无需数据库迁移。投资报表按同一账本重新归期，月底与年末的历史金额可能在相邻月份间移动。已保存的复盘记录保留原指标，新保存记录携带日期口径。回滚代码即恢复旧报表读模型。

## 日历依据

- [上海黄金交易所交易业务规则及夜市归属](https://www.sge.com.cn/upload/file/201911/29/d84ac8bfb32c4660b6b740a7071802b5.pdf#page=32)
- [纽约证券交易所交易时段与节假日](https://www.nyse.com/trade/hours-calendars)
- [建信纳斯达克 100 基金合同](https://e.boc.cn/cmsimage/ezcms/public/89968496/20250213/5ed408f057e94a129441a5a81da9e087.pdf) · [2026 年境外节假日公告](https://pdf.dfcfw.com/pdf/H2_AN202512301811063751_1.pdf)
- [银华旗下基金 2026 年感恩节公告](https://pdf.dfcfw.com/pdf/H2_AN202611221831934194_1.pdf)
- [港交所 2025 日历](https://www.hkex.com.hk/-/media/HKEX-Market/Services/Circulars-and-Notices/Participant-and-Members-Circulars/SEHK/2024/ce_SEHK_CT_063_2024.pdf#page=1)
- [港交所 2026 日历](https://www.hkex.com.hk/-/media/HKEX-Market/Services/Circulars-and-Notices/Participant-and-Members-Circulars/SEHK/2025/cc_SEHK_CT_075_2025.pdf#page=1)
- [港交所 2027 日历](https://www.hkex.com.hk/-/media/HKEX-Market/Services/Circulars-and-Notices/Participant-and-Members-Circulars/SEHK/2026/cc_SEHK_CT_077_2026.pdf#page=2)
