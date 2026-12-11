---
tags: ["task-station", "workbench", "navigation"]
status: draft
date: 2026-12-10
source: app/web/src/App.tsx:342
---

# 任务工位导航范围缓存

结论：任务工位导航范围缓存需随任务 ID 与路由页面变化而刷新；仅以任务 ID 缓存会在任务详情新增工位后误拒绝工作台访问。

来源：[App.tsx](../../app/web/src/App.tsx) 的任务范围键与加载逻辑。

【待人工审核：确认后改为 status: confirmed】
