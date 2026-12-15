---
tags: ["改善任务", "任务版本", "复测"]
status: draft
date: 2026-12-14
source: app/api/src/modules/stations/stations.service.ts; app/web/src/pages/WorkbenchPage.tsx
---

一句话结论：任务级复测修订以任务自身的要素/循环版本为准，版本清单不应由共享工位 `station.version` 截断；工作台需沿用复测接口返回的修订号读取和提交。

为什么：任务锁定的 `t_task_station.bol_version` 是比较基线，共享工位版本指针不代表任务内复测修订。

来源指针：实现见 [stations.service.ts](../../app/api/src/modules/stations/stations.service.ts) 与 [WorkbenchPage.tsx](../../app/web/src/pages/WorkbenchPage.tsx)；既有版本决策见 [task revision sealing](../decisions/2026-12-10-task-revision-sealing.md)。

【待人工审核：确认后改为 status: confirmed】
