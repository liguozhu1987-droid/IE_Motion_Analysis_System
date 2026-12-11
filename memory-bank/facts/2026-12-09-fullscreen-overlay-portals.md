---
tags: ["web-ui", "fullscreen", "portal", "workbench"]
status: draft
date: 2026-12-09
source: app/web/src/components/portalTarget.ts
---

结论：工作台自绘浮层在全屏模式须 Portal 到包含触发器的 `document.fullscreenElement`；dialog 内优先挂载该 dialog，普通页面仍使用 `document.body`。

判定依据：body 下的 Portal 菜单不属于 fullscreen top layer，隔离浏览器回归验证过循环状态与动作类型菜单的全屏交互。

来源指针：[portalTarget.ts](../../app/web/src/components/portalTarget.ts)、[workbench-segments.cjs](../../app/api/test/workbench-segments.cjs)、[test-select-menu-dialog.cjs](../../app/web/test-select-menu-dialog.cjs)。

【待人工审核：确认后改为 status: confirmed】
