---
tags: ["我的工作台", "任务权限", "工位 ACL", "数据隔离"]
status: draft
date: 2026-11-25
source: app/api/src/modules/decomposition-tasks/tasks.service.ts
---

一句话结论：工作台仅汇总当前用户可见任务与其可见工位；任务成员身份不会扩展工位 ACL，任务范围解析异常会阻断聚合。

为什么：避免任务级参与权限被误用为工位数据授权，或查询异常时退化为未过滤结果。

判定：`task-lifecycle` 隔离契约覆盖成员与工位访问隔离；任务范围实现见 [tasks.service.ts](../../app/api/src/modules/decomposition-tasks/tasks.service.ts) 和 [task-scope.service.ts](../../app/api/src/core/task-scope/task-scope.service.ts)。

来源指针：实现与验证摘要见 [开发记录](../../handoff/03-开发记录.md)；任务状态见 [任务看板](../../handoff/02-任务看板.md)。

【待人工审核：确认后改为 status: confirmed】
