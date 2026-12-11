---
tags: ["workbench", "cycle-reuse", "timeline-focus"]
status: draft
date: 2026-12-09
source: app/web/src/pages/WorkbenchPage.tsx
---

结论：复用本视频其他循环后，时间线应选中并显示目标循环中新复制动作的首项；单片段新增仍选中新片段。

判定依据：`copyDraftCycle` 记录并定位首个复制动作起点，隔离浏览器验证从右侧视口复用后首项处于可视区。

来源指针：[WorkbenchPage.tsx](../../app/web/src/pages/WorkbenchPage.tsx)、[workbench-segments.cjs](../../app/api/test/workbench-segments.cjs)。

【待人工审核：确认后改为 status: confirmed】
