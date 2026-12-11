---
tags: ["AI浪费识别", "人工复核", "校验轨迹"]
status: draft
date: 2026-12-10
source: app/api/src/modules/ai-waste/ai-waste.service.ts
---

结论：浪费问题能否直接转入改善须使用服务端 `issueRequiresManualReview` 判定；仅检查 `five_w.assessment_status` 会漏掉 `validation_trace` 中的复核标记。

来源指针：[ai-waste.service.ts](../../app/api/src/modules/ai-waste/ai-waste.service.ts)、[AiWastePage.tsx](../../app/web/src/pages/AiWastePage.tsx)。

【待人工审核：确认后改为 status: confirmed】
