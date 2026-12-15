---
tags: ["task-station", "operation-mode", "database-schema"]
status: draft
date: 2026-12-12
source: app/api/src/entities/task-station.entity.ts; app/api/scripts/migrate.ts
---

# 任务工位作业模式列

结论：`t_task_station.operation_mode` 的 schema 契约为 `NVARCHAR(24) NOT NULL DEFAULT 'person_only'`。

来源指针：实体定义与幂等迁移见 `app/api/src/entities/task-station.entity.ts`、`app/api/scripts/migrate.ts`；生产元数据已于 2026-12-12 只读核验。

【待人工审核：确认后改为 status: confirmed】
