---
tags: ["改善对比", "人工要素映射", "Case", "复测验证"]
status: draft
date: 2026-12-10
source: deliverables/改善对比模块现状评估与功能策划-20261210.md#13
---

改善对比中的人工要素映射只用于措施归因；Case 验证只把映射后版要素的标准工时写入 `after_ct`，不得改写 `actual_save_s` 或分摊工位净 ΔCT。

判定：已在现有 `t_improvement_case` 上扩展后版号与映射快照，并通过隔离 API 与 UI 回归；用户已授权生产迁移，四个新增列已在 `CN_AME` 确认存在；真实业务任务验收仍待授权页面。

来源指针：`app/api/src/modules/improvement-cases/improvement-cases.service.ts`、`app/web/src/components/LineScenarioComparison.tsx`、`handoff/03-开发记录.md`。

【待人工审核：确认后改为 status: confirmed】
