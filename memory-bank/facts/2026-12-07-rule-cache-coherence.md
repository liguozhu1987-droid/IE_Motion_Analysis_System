---
tags: ["rules", "cache", "multi-instance"]
status: draft
date: 2026-12-07
source: app/api/src/core/rules/rules.service.ts
---

结论：规则读取缓存按 API 进程隔离；发布时只更新当前进程会导致其他进程继续返回旧规则，跨进程同步实现见 `app/api/src/core/rules/rules.service.ts`。

【待人工审核：确认后改为 status: confirmed】
