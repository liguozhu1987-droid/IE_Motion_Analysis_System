---
tags: ["收益", "任务级对比", "瓶颈CT", "CBCO Volume"]
status: current
date: 2026-12-14
source: user-confirmed; app/api/src/modules/compare/; app/web/src/components/LineScenarioComparison.tsx
---

> 部分口径已被 [`2026-12-14-factory-hourly-benefit-rate.md`](./2026-12-14-factory-hourly-benefit-rate.md) 替代：小时费率改为按工厂配置；本决策其余任务级计算口径继续有效。

> 关于 AI 建议、Suggestions 与改善 Case 的年化估算已由 [`2026-12-15-task-benefit-hours-only.md`](./2026-12-15-task-benefit-hours-only.md) 取代；任务级瓶颈 CT 与年度 Volume 口径仍有效。

## 目标

将改善对比的货币收益统一放在改善任务/产线场景级计算，避免把单工位 CT 变化误当作产线收益。

## 可选方案（表格：方案 / 说明 / 结论）

| 方案 | 说明 | 结论 |
|---|---|---|
| 单工位按自身 ΔCT 计算收益 | 无法体现产线瓶颈约束，可能重复计算 | 不采用 |
| 对所有工位 CT 节省求和 | 与产线节拍改善不等价，易重复累计 | 不采用 |
| 任务项目 Volume × 瓶颈 CT 前后差 | 以任务项目和产线瓶颈变化计算一次任务级收益 | 采用 |

## 最终选择

任务级年化收益 = `(改善前全线瓶颈 CT - 改善后全线瓶颈 CT) / 3600 × 产线小时费率 × Volume`。小时费率取现有产线 `benefit_params.rate_yuan_per_hour`；Volume 只取当前任务项目快照对应的 CMC `cbco_records` 记录，`Year` 为下一自然年，`Volume` 为预测年产量，不按 `allocation_ratio` 加权。若前后瓶颈工位变化，按改善前最大 CT 减改善后最大 CT。单工位对比不计算货币收益。

缺少有效费率、任务项目号、年度记录或有效 Volume 时阻断金额计算并展示原因，不使用默认值或其他项目数据。若瓶颈 CT 上升，保留负收益结果。其他既有改善建议/Case 估算公式不在本决策范围内。

## 理由

- 产线每件产出的节拍由瓶颈约束；工位级 CT 减少不能直接相加成产线收益。
- 用户明确选择按改善前后全线最大 CT 差、任务项目单独取量、不按分配比例加权。
- 既有小时费率配置可复用；年度 Volume 来自 CMC 只读主数据，避免维护重复数据。

## 风险

- 任务项目快照或 CBCO 年度预测量过期时，计算仍会按该快照对应记录显示；缺记录时不降级到其他项目。
- Volume 为 0 时结果为 0；负值或非数值不作为有效量。
- CMC 不可达时页面仍展示 CT 对比，但不计算金额并明确告警。

## 否选项

- 不按工位分别计算或累加收益。
- 不把单件作业内容总和的变化作为瓶颈节拍变化。
- 不用日产量 × 365 或落地率代替 CMC 年度 Volume。
- 不从同线其他项目、allocation_ratio 或默认值推算当前任务项目的 Volume。

## 后续

实现与验证记录见 `handoff/03-开发记录.md` 的 T235 条目。
