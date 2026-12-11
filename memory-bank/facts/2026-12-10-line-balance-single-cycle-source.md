---
tags: ["产线平衡规划", "作业循环", "标准工时"]
status: draft
date: 2026-12-10
source: app/api/src/modules/line-balance-planning/planning-source-elements.ts
---

规划来源按工位锁定版本和独立作业段聚合标准循环动作，每个基准动作只纳入一次；实现复用 `aggregateCycleElements`。

为什么：重复观测循环用于估算每件标准时间，不应把相同动作重复计入规划作业数和工时。

判定：每个独立作业段分别聚合；周期作业及无循环关联的历史动作保留既有处理方式。此规则待人工审核确认。

来源指针：[规划来源循环聚合](../../app/api/src/modules/line-balance-planning/planning-source-elements.ts)；[循环动作聚合器](../../app/api/src/modules/elements/cycle-metrics.ts)。

【待人工审核：确认后改为 status: confirmed】
