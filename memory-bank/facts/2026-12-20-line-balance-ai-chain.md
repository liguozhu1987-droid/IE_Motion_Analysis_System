---
tags: ["Line Balance", "AI Harness", "评分卡", "LLM"]
status: draft
date: 2026-12-20
source: "app/api/src/modules/line-balance-planning/plan-scorecard.ts; plan-proposal-validator.ts; line-balance-planning.service.ts; app/api/test/line-balance-ai-proposal.cjs"
---

结论：线平衡评分卡权重为 瓶颈35 / Takt20 / SX20 / 平衡率15 / 改动成本10，硬门禁失败总分为 0；指标全部来自 `analyzeLineBalancePlan()`。`reference_total` 为"基线对基线、零改动"的参照分，`total < reference_total` 触发 `objective-regression`（flag，默认不勾选，不阻断）。
结论：`POST /tasks/:taskId/line-balance-plans/:planId/ai-proposals` 现在是完整链路：提案（传入或 LLM）→ 校验 → 评分 → `clone()+save()` 落新草稿或拒绝 → 审计 `ai_accept/ai_discard/ai_propose`，`after_json` 含 model、prompt_version、proposal_hash、scorecard。LLM 走 `LlmGatewayService` 的 strict json_schema，开关 `AI_LINE_BALANCE_ENABLED` 默认 false，关闭且未传提案时直接 503 且零外部请求。
结论：落草稿时 `item_id/op_id` 不沿用源方案，由 save 重新生成，避免主键冲突。
验证：`test:line-balance-ai-proposal` 等 6 个线平衡测试与 db-scope-check 全通过；未改表结构、未写生产配置。

【待人工审核：确认后改为 status: confirmed】
