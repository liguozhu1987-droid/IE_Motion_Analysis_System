---
tags: ["Line Balance", "AI Harness", "提案校验", "可行域"]
status: draft
date: 2026-12-20
source: "app/api/src/modules/line-balance-planning/plan-proposal.types.ts; plan-proposal-validator.ts; plan-feasible-generator.ts; app/api/test/line-balance-plan-proposal.cjs; line-balance-plan-feasible.cjs"
---

结论：A 批协议与校验已落地：`plan-proposal.types.ts` 定义 10 类操作、`src:element:category` / `id:item` 寻址、strict JSON Schema（`LINE_BALANCE_PROPOSAL_SCHEMA`）与禁止字段；`plan-proposal-validator.ts` 实现 17 个违规码（`objective-regression` 依赖评分卡，标记为 DEFERRED），严重级别 blocking / drop_op / flag。
结论：B 批可行域生成已落地：`plan-feasible-generator.ts` 用 LPT + 有界局部改进，按阶段分段（为后续阶段预留工位、允许相邻阶段共用边界工位）保证路线单调，输出 balance-first / takt-first / minimal-change 三个候选；固定工位数为主，Takt 模式按 `ceil(总工时/Takt)` 推导工位数；不可行码 `takt_below_node_time / takt_below_lower_bound / takt_not_met / takt_missing / station_capacity_exceeded / route_window_blocked`。
验证：`test:line-balance-proposal`、`test:line-balance-feasible`、既有 engine/diff/constraints 回归与 `ops:db-scope-check` 全部通过；未接 LLM、未写规则数据、未改表结构。

【待人工审核：确认后改为 status: confirmed】
