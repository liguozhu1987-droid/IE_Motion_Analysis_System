---
tags: ["周期作业", "标准工时", "数据模型"]
status: draft
date: 2026-12-07
source: app/api/src/modules/elements/cycle-metrics.ts; app/api/scripts/migrate.ts
---

周期作业在 `t_element` 保存单次观测工时与频次，分析时按频次（循环单位再乘平均合格件/循环）折算为单件标准工时；权威实现见上述来源。

【待人工审核：确认后改为 status: confirmed】
