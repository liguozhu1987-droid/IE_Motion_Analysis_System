---
tags: ["line-balance-planning", "sql-server", "parameter-limit"]
status: draft
date: 2026-12-09
source: app/api/src/modules/line-balance-planning/line-balance-planning-batches.ts
---

产线平衡方案的源范围查询按 200 个范围分批、实体写入按 80 行分批，以避免 SQL Server 单请求 2,100 参数上限；实现见 `line-balance-planning.service.ts`。

【待人工审核：确认后改为 status: confirmed】
