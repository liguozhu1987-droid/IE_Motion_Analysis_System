---
tags: ["改善闭环", "Case", "人工效果确认", "复测CT"]
status: draft
date: 2026-12-14
source: app/api/src/modules/improvement-cases/improvement-cases.service.ts; app/web/src/components/LineScenarioComparison.tsx
---

# Case 人工效果确认与复测验证

## 一句话结论
人工效果确认只核验已回填的措施、完成日期和实际节省；只有改善对比中的复测版本及要素映射流程可以写入 Case `after_ct` 并推进改善任务为“已验证”。

## 为什么 / 判定
人工实绩不等同工位 CT；`after_ct` 为空表示仅有人工效果确认，非空表示存在版本复测 CT。未增加表结构。

## 来源指针
实现见 `app/api/src/modules/improvement-cases/improvement-cases.service.ts`、`app/web/src/pages/CasesPage.tsx`、`app/web/src/components/LineScenarioComparison.tsx`；契约见 `app/api/test/improvement-cases-contract.cjs`。

【待人工审核：确认后改为 status: confirmed】
