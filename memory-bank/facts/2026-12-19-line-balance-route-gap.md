---
tags: ["Line Balance", "规划约束", "AI Harness", "版本管理"]
status: draft
date: 2026-12-19
source: "app/api/src/modules/line-balance-planning/planning-engine.ts; app/api/src/modules/line-balance-planning/line-balance-planning.service.ts; app/web/src/line-balance-plan-utils.ts; deliverables/线平衡规划模块评估与AI-Harness设计-20261219.md"
---

结论：线平衡规划的工序先后关系由 `station_order` / `op_order` 行序号**派生**（`buildPlanningDependencies`），不存在独立工艺路线实体；跨工位无先后边（仅同一 OP 跨站才有边），因此**移动作业到其他工位不会触发任何工艺顺序违规**。依赖表每次保存先删后插，属派生缓存而非可审计约束。

结论：`standard_time_s` 仅校验 `≥0`，未校验与来源 `std_time` 的守恒关系；合并/拆分/取消可自由改写工时而不被发现，AI 辅助必须先补「Σ子项 = 来源标准时间（±0.01s）」校验。

结论：`assertPublishable` 只检查来源指纹、`issues` 为空、瓶颈 > 0；`takt_load_pct > 100%` 仅红色展示，**不阻断送审/发布**。

结论：作业分配表「工位 CT」按 `station_code` 累加 Work/Walk/Wait（`planCumulativeCtByItemKey`），平衡图与送审用 `station_rows[].ct_s`（并行阶段取 max、纯设备站取机器 max）；存在并行组时两处数值不同，与设计稿 §14「同源」描述不一致。→ 2026-12-19（T254）已修复：前端累加函数已删除，表格改为 `planStationCtByItemKey` 直接取 `station_rows[].ct_s`，两处同源。

结论：方案版本仅有 `version_no` / `parent_plan_id` / 状态机（draft→in_review→published→superseded）+ 来源指纹 + 每任务唯一 published 索引；**无版本 diff、无评分、无 AI 提案来源标记**；`t_audit_log` 只记录「删除动作要素」，送审/发布/退回不写审计；`version_no = count(*)+1` 存在并发撞号风险。

结论：当前环境无制造行业线平衡/产线设计 Skill：项目 `skills/` 仅 `motion-analysis-improvement`，`.claude/skills/` 仅 `memory-bank`，全局 `~/.claude/skills` 36 个目录均为设计/文档/办公类，会话可用技能清单亦无对应项。

更新（2026-12-19，T253）：已在 `app/api/src/modules/line-balance-planning/plan-constraints.ts` 落地派生式约束（跨工位阶段倒置、纯设备工位锚点、工时守恒、Takt 门禁），结果并入 `analysis.issues`，阻断送审/发布；数据库仍无工艺路线表，`t_line_balance_plan_dependency` 仍是派生缓存，路线阶段口径为 `t_task_station.seq_no`。

【待人工审核：确认后改为 status: confirmed】
