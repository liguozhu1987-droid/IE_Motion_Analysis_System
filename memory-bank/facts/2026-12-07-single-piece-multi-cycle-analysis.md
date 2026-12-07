---
tags: ["多循环", "单件工时", "动作分析", "合格产量"]
status: draft
date: 2026-12-07
source: ../decisions/2026-12-07-single-piece-multi-cycle-analysis.md; app/api/src/modules/elements/cycle-metrics.ts
---

# 多件多循环的单件工时口径

结论：代表循环提供唯一动作描述；纳入循环的总时长与对齐动作标准工时分别除以合格总产量，形成单件 CT 与单件动作工时。

为什么：避免多循环动作行重复计数，并使多件循环与单件工时处于同一分析维度。

补充说明：旧草稿 [2026-11-26-multicycle-analysis.md](./2026-11-26-multicycle-analysis.md) 未定义多件循环的产量归一口径；本条是其扩展，不改写旧草稿。

来源：决策记录 [2026-12-07-single-piece-multi-cycle-analysis.md](../decisions/2026-12-07-single-piece-multi-cycle-analysis.md)；实现见 `cycle-metrics.ts`。

【待人工审核：确认后改为 status: confirmed】
