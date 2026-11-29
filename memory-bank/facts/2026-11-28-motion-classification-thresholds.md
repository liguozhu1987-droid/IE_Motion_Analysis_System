---
tags: ["AI自动分解", "motion_standard", "分类阈值"]
status: draft
date: 2026-11-28
source: "app/web/src/pages/StandardConfigPage.tsx; app/web/src/pages/AiSegmentPage.tsx; app/web/docs/AI-SEGMENT-EVAL.md"
---

# 运动分类阈值的规则来源

## 一句话结论
运动能量分类使用 `motion_standard.ai_segment` 的有效发布阈值；缺失、无效或读取失败时显式使用内置默认值并报告来源，修改本地默认规则不等同于发布生产规则。

## 为什么
阈值由动作标准配置页维护，分析运行时需明确区分已发布规则与回退默认值，避免静默使用未发布配置。

## 判定
实现已通过阈值回归测试、Web typecheck/build 与本地模拟浏览器验证；尚未发布或部署，故本结论为 draft。

## 来源指针
- `app/web/src/pages/StandardConfigPage.tsx`
- `app/web/src/pages/AiSegmentPage.tsx`
- `app/web/docs/AI-SEGMENT-EVAL.md`
- `handoff/03-开发记录.md`（2026-11-28 AIS-P0-3）

【待人工审核：确认后改为 status: confirmed】
