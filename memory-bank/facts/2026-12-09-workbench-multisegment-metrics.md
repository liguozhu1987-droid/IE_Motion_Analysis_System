---
tags: ["workbench", "decomposition-segments", "station-metrics"]
status: draft
date: 2026-12-09
source: app/web/src/workbench-cycle-metrics.ts
---

## 结论
工作台工位摘要按多作业段统一统计，TT 使用任务锁定快照；时间线与编辑仍按当前段统计。

## 为什么
工位级 CT/要素摘要若只读取当前段，会与任务目标 TT 和服务端分析/导出使用的多段口径不一致。

## 判定
工位级摘要纳入所有段的要素数，CT 与分类工时按 `include_in_ct` 聚合，VA 占比使用汇总 VA÷汇总 CT；TT 不按段求和。

来源：[workbench-cycle-metrics.ts](../../app/web/src/workbench-cycle-metrics.ts)、[stations.service.ts](../../app/api/src/modules/stations/stations.service.ts)

【待人工审核：确认后改为 status: confirmed】
