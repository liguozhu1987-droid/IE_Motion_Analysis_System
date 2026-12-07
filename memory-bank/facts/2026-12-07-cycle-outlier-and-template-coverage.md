---
tags: ["异常值", "循环实测CT", "模板覆盖率"]
status: draft
date: 2026-12-07
source: ../decisions/2026-12-07-cycle-outlier-and-template-coverage.md; app/api/src/modules/elements/cycle-metrics.ts; app/web/src/pages/AnalysisPage.tsx
---

# 循环异常动作与模板覆盖统计

结论：动作级异常样本仅从统计聚合剔除，实测 CT/CV 只扣除异常动作区间并集，模板分析按动作展示有效样本、覆盖、缺失与异常循环。

为什么：保留原始观察，同时避免异常动作时间污染单件工时和循环指标。

判定：异常阈值、最小样本门槛与区间处理口径见决策记录；实现见来源代码。

来源：`../decisions/2026-12-07-cycle-outlier-and-template-coverage.md`、`app/api/src/modules/elements/cycle-metrics.ts`、`app/web/src/pages/AnalysisPage.tsx`。

【待人工审核：确认后改为 status: confirmed】
