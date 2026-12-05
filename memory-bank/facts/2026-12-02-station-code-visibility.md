---
tags: ["工位", "编码唯一性", "访问控制"]
status: draft
date: 2026-12-02
source: app/api/src/modules/stations/stations.service.ts; app/api/scripts/migrate.ts; user-confirmed business rule 2026-12-02
---

一句话结论：未部署基线将内部 `station_id` 与业务工位编码混用并全局查重；用户已确认不同产线可复用编码和名称，任务选站应按产线列出并仅授予任务范围访问。

判定：不可见工位仍可能造成冲突，是全局主键/查重与 owner/共享 ACL 可见范围不一致所致。目标业务口径已由用户确认；代码改动仍未完成、未完整验证或部署，详见 [T94](../../handoff/02-任务看板.md) 与 pending handoff。权威实现入口见 [stations.service.ts](../../app/api/src/modules/stations/stations.service.ts) 与 [migrate.ts](../../app/api/scripts/migrate.ts)。

【待人工审核：确认后改为 status: confirmed】
