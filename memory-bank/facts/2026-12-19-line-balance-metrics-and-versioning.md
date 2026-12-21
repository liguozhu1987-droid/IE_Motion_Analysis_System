---
tags: ["Line Balance", "指标口径", "版本号", "并发"]
status: draft
date: 2026-12-19
source: "app/api/src/modules/line-balance-planning/planning-engine.ts; app/api/src/modules/line-balance-planning/line-balance-planning.service.ts; app/api/test/line-balance-planning-engine.cjs"
---

结论：平滑指数 SX 定义为 `√Σ(C − CT_i)²`，`C = max(station_rows[].ct_s)`（工位最大 CT，不含人员负荷），与作业分配表、平衡图共用 `station_rows[].ct_s`；空工位按 0 计入，`C=0` 时返回 0。工位平衡率的分母是"全线瓶颈"（含 OP 人员负荷），因此人员成为瓶颈时 SX 与平衡率的基准不同；Takt 负荷 = 全线瓶颈 / Takt。SX 量纲为秒，只适合同一条线内比较。

结论：方案版本号在 `clone`/`create` 中统一由事务内 `nextPlanVersion()` 生成：`SELECT COALESCE(MAX(version_no),0)+1 FROM t_line_balance_plan WITH (UPDLOCK, HOLDLOCK) WHERE tenant_id=@0 AND task_id=@1`，依赖既有索引 `idx_line_balance_plan_task_status(tenant_id, task_id, status)` 的键范围锁；不再使用 `count(*)+1`，也不写死 1。无新增表/列/索引。

待验证：真实 SQL Server 下的双事务并发复制压测未执行（本轮不连库）。

结论：方案审计统一写入既有 `t_audit_log`（`entity=line_balance_plan`，`entity_id=plan_id`），动作前缀 `line_balance_plan_*`，`before_json/after_json` 内含版本、状态、来源指纹与指标快照；AI 提案留痕入口为 `POST :planId/ai-proposals`（仅审计不改方案）。版本对比按 `source_element_id + time_category` 匹配（克隆会重建 item_id），接口 `GET :planId/diff?baseline=`。

【待人工审核：确认后改为 status: confirmed】
