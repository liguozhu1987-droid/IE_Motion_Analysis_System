---
tags: ["多循环", "单件工时", "动作覆盖率", "异常循环"]
status: draft
date: 2026-12-07
source: ../decisions/2026-12-07-cycle-action-coverage-correction.md; app/api/src/modules/elements/cycle-metrics.ts; app/web/src/workbench-cycle-metrics.ts
---

# 多循环动作覆盖与异常样本口径

结论：动作标准工时只按该动作有效观测循环的合格产量归一；基准动作由所选模板或正常循环覆盖率至少 2/3 确定，异常/未完成循环重新纳入后仅进入实测 CT/CV，不进入标准 CT。

为什么：避免缺失动作按零秒摊薄，并限制低覆盖动作及异常循环污染标准工时。

判定：详见决策记录；实现与导出说明见来源代码路径。

来源：`../decisions/2026-12-07-cycle-action-coverage-correction.md`、`app/api/src/modules/elements/cycle-metrics.ts`、`app/api/src/modules/batch-export/workbook.ts`。

【待人工审核：确认后改为 status: confirmed】
