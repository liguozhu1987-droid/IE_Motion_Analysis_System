---
tags: ["analysis", "decomposition-segments", "sequence"]
status: draft
date: 2026-12-09
source: app/api/src/modules/elements/segment-metrics.ts
---

## 结论
多作业段工位分析输出使用按段序连续的工位级 `seq`，并保留 `segment_seq` 表示段内序号；段内工作台编辑仍使用局部序号。

## 为什么
不同段的局部序号会重复，若直接拼接会导致明细排序和依序关联混淆。

## 判定
工位分析及分段导出应复用分段聚合结果；工作台单段编辑继续保持原序号语义。

来源：[segment-metrics.ts](../../app/api/src/modules/elements/segment-metrics.ts)

【待人工审核：确认后改为 status: confirmed】
