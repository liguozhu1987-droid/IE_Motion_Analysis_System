---
tags: ["ai-waste", "issue-status", "frontend-refresh"]
status: draft
date: 2026-12-09
source: app/web/src/pages/AiWastePage.tsx
---

结论：问题转入改善成功后，前端应采用接口返回的已更新条目，并丢弃过期并发刷新结果，避免旧状态覆盖新状态。

判定依据：`settle` 返回已更新问题；页面轮询/刷新与状态写入并发时，未排序的异步响应可能造成 UI 状态回退。

来源指针：[AiWastePage.tsx](../../app/web/src/pages/AiWastePage.tsx)、[ai-waste.service.ts](../../app/api/src/modules/ai-waste/ai-waste.service.ts)。

【待人工审核：确认后改为 status: confirmed】
