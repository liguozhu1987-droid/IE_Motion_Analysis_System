---
tags: ["Line Balance", "AI Harness", "评审面板", "评测"]
status: draft
date: 2026-12-20
source: "app/web/src/components/LineBalanceAiProposalPanel.tsx; app/web/src/pages/LineBalancePlanPage.tsx; app/api/src/modules/line-balance-planning/line-balance-planning.service.ts; scripts/eval/eval-line-balance.cjs; scripts/gates/run-line-balance-eval-gate.cjs; deliverables/line-balance/eval/fixtures.json"
---

结论：线平衡 AI 提案评审面板在 `LineBalancePlanPage` 指标条下方以折叠面板出现，展示摘要、blocking/flag/drop_op 三级违规、评分 vs `reference_total` 与 objective-regression 提示；「接受」把预览提案原样回传（`apply:true` + `proposal_hash`）后落新草稿并刷新版本链，「丢弃」只写 `line_balance_plan_ai_discard`。
结论：`POST .../ai-proposals` 响应新增 `source('provided'|'llm')` 与 `proposal`（摘要/操作/ECRS/风险），DTO 新增 `discard`/`discard_reason`；拒绝、预览、采纳、丢弃四条路径回传同一提案正文，便于前端原样回传而不重复调用 LLM。
结论：F 批评测夹具 `deliverables/line-balance/eval/fixtures.json` 当前为 `status: demo` 的结构自检数据，**不是**生产库中人工发布过的历史两版方案；门禁对 demo/占位 labeler 一律 `SKIPPED`（退出码 78），换成 `status: verified` + 真实标注人后才允许 `--enforce`。
结论：评测器 `scripts/eval/eval-line-balance.cjs` 用 B 批确定性生成器产候选，转成「停靠空闲位 + 站内重排」两阶段提案，走同一校验器/评分卡；7 项指标中「解析失败率」在无 LLM 调用记录时记 N/A 且不计入验收总数，避免用 0/0 冒充达标。
结论：评测报告归档在 `deliverables/gates/line-balance-eval/<时间戳>.json`（独立子目录，避免覆盖 ai-segment 的 `latest.json`）；门禁 id 为 `eval:line-balance`，advisory + allowSkip。
验证：`test:line-balance-ai-panel`、`test:css-classes`、Web typecheck、6 个线平衡 API 测试、`eval:line-balance:run`（6/6）与 `eval:line-balance`（SKIP 78）均按预期；详见 `handoff/03-开发记录.md` T261。
遗留：生产真值需人工导出脱敏的历史两版方案；未启动 E 批、无 DDL。

【待人工审核：确认后改为 status: confirmed】
