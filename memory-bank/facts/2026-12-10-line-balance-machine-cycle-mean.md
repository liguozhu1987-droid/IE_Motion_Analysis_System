---
tags: ["产线平衡规划", "设备自主运行", "多循环"]
status: draft
date: 2026-12-10
source: app/api/src/modules/line-balance-planning/planning-source-elements.ts
---

同一循环动作的有效设备自主运行区间按纳入统计的标准循环样本合格产量归一为每件平均，并仅生成一条并行 Machine 计划项。

为什么：重复循环提供时间样本，不应把设备区间重复累加成单件工时；只有带有效设备起止时间的样本参与归一。

判定：自主 Machine 项显示在 WCT/排程中，但不计入 OP 人员负荷或工位累计 CT。此汇总口径待人工审核确认。

来源指针：[规划来源设备区间聚合](../../app/api/src/modules/line-balance-planning/planning-source-elements.ts)；[规划 Machine 项映射](../../app/api/src/modules/line-balance-planning/plan-source-activities.ts)。

【待人工审核：确认后改为 status: confirmed】
