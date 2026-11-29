---
tags: ["AI浪费识别", "WV6", "ECRS", "证据锚点", "用量追踪"]
status: draft
date: 2026-11-27
source: "app/api/src/modules/ai-waste/validator.ts; app/api/src/modules/ai-waste/ai-waste.service.ts; app/api/src/modules/ai-waste/prompt.ts"
---

# AI 浪费识别 WV6 校验与恢复

## 一句话结论
WV6 以结构化 ECRS 枚举为判定来源，并对 VA 建议做否定词感知的动作矛盾检查；另有逐要素原文锚点提示、最多一次语义失败修复重试和批次 token 累计，证据及 VA 限制仍保持 fail-closed。

## 为什么
WV5 生产失败批次显示建议文本关键词可能影响 ECRS 判定，且已完成的模型调用未同步反映在失败批次 token 总数中。

## 判定
实现已通过 API build、typecheck 与浪费识别回归；真实模型效果仍待部署后复测，因此本结论为 draft。

## 来源指针
- `app/api/src/modules/ai-waste/validator.ts`
- `app/api/src/modules/ai-waste/prompt.ts`
- `app/api/src/modules/ai-waste/ai-waste.service.ts`
- `handoff/03-开发记录.md`（2026-11-27 WV6）

【待人工审核：确认后改为 status: confirmed】
