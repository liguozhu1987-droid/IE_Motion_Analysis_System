---
tags: ["AI浪费识别", "状态刷新", "HTTP缓存"]
status: draft
date: 2026-12-10
source: app/web/src/api.ts
---

结论：浪费识别 `latest` 与 `items` 状态读取需禁用 HTTP 缓存；结算 POST 不会自动使不同 URI 的 GET 缓存失效。

来源指针：[api.ts](../../app/web/src/api.ts)、[ai-waste.controller.ts](../../app/api/src/modules/ai-waste/ai-waste.controller.ts)；此前的前端请求竞态防护见 [2026-12-09-ai-waste-transfer-refresh.md](./2026-12-09-ai-waste-transfer-refresh.md)。

【待人工审核：确认后改为 status: confirmed】
