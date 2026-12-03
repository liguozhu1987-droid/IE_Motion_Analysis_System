---
tags: ["AI浪费识别", "LLM超时", "运行配置"]
status: draft
date: 2026-11-27
source: handoff/03-开发记录.md（2026-11-27）；app/api/src/modules/ai-waste/ai-waste.service.ts；app/api/src/ai/llm-gateway.service.ts；app/api/src/core/config/configuration.ts
---

# AI 浪费识别专用 LLM 超时

## 一句话结论
浪费识别通过独立配置 `AI_WASTE_TIMEOUT_MS`（默认 180000 ms）避免受全局 30 秒模型超时限制，并按要素数分配最高 16000 tokens 的输出预算；配置与调用位置见来源。

## 为什么
批次 `95d04a7a` 先后暴露全局 30 秒超时和 4000 completion-token 输出上限导致的 JSON 解析失败。

## 判定
代码修复及本机 API 更新已完成，真实模型重试待用户验证；本事实为 draft。

## 来源指针
- `handoff/03-开发记录.md`（2026-11-27）
- `app/api/src/modules/ai-waste/ai-waste.service.ts`
- `app/api/src/core/config/configuration.ts`
