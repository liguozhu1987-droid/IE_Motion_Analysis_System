---
tags: [line-balance, machine-time, planning, ct]
status: confirmed
supersedes:
  - 2026-12-09-line-balance-machine-time-scope
  - 2026-12-09-machine-parallel-detail-export
---

> 已被 [独立设备主体与工位节拍决策](./2026-12-11-independent-machine-actor-cycle-time.md) 替代：本文件的 CT 排除规则继续适用于人员动作附属设备区间；纯设备主体 `actor_kind=machine` 按新决策参与工位 CT。

# 线平衡规划：设备自主运行区间纳入 Machine 项（但不计入工时累计）

## 选择
设备自主运行区间（`t_element` 的 `machine_desc` / `machine_start_ms` / `machine_end_ms`）在「产线平衡规划」中：

1. **生成独立的 Machine 规划项**：与人员动作项并列，同一 `source_element_id`、同一并行组（人员动作与设备运行并行）。
2. **工时取实测时长**：`(machine_end_ms - machine_start_ms) / 1000`，不乘人员评比/宽放。
3. **不计入工时累计**：Machine 项不进工位累计 CT（`planCumulativeCtByStation` 跳过 machine）、不进引擎 `ct_s`（`Math.max` 中移除 machineDuration，仅当 `operator_required=1` 时作为人员时间经 `byOp` 计入）。
4. **仍在甘特图与 WCT 图例中展示**：时间轴（timeline）保留 Machine 项排程位置，图例标识 Machine（teal）。

## 理由
- 用户反馈：PA10 工位已叠加设备运行时间标识，但线平衡规划 Machine 列为空，需要展示出来。
- 但设备自主运行是「设备在跑、人不占用」，不应计入人员工时/瓶颈，故单独成项、不进 CT。

## 与旧决策的关系
- 覆盖 `2026-12-09-line-balance-machine-time-scope`（原「设备区间仅作辅助明细、不进 Machine 列」）。
- 覆盖 `2026-12-09-machine-parallel-detail-export` 中「设备区间不生成规划 Machine 项」的部分；辅助明细导出、不乘宽放等结论保留。

## 风险
- 「机器自动」历史动作类型仍映射为 Machine，且其 `operator_required` 默认 0，同样不再计入 CT。若历史站依赖其计入 CT，需人工复核。
