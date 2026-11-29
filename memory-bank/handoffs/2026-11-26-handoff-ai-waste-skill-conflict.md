---
tags: ["AI浪费识别", "动素分类", "方法论冲突"]
status: done
date: 2026-11-26
source-agent: Copilot SDK
target-agent: 下一个接手 Agent
---

# 交接单：AI 浪费识别技能化前的动素分类口径裁决

## 项目目标

修复浪费识别页 AI 诊断回退模板造成的误解，并使 AI 问题识别与改善措施按 `skills/motion-analysis-improvement` 的步骤生成、校验和待审展示。

## ✅ 已完成 & 已确认事实

- 用户已确认将“AI诊断”改为完整技能流程，并确认 LLM 不可用时明确报错，不用模板伪装成 AI 成功结果。
- 用户已裁决：结果仅呈现 VA/RNVA/NVA，不显示“有效/辅助/无效动素”分类；后续按现行增值性分类继续，不再需要裁决“检查(I)”属于哪类动素学类别。
- 页面“AI诊断”当前调用 `/stations/:id/analysis/diagnose`，不是逐项浪费识别接口；系统模板文案来自 `AiInsightService` 对 LLM 异常的宽泛捕获。其配置使用全局 `.env` AI 开关/端点；浪费识别则读取 AI 配置页的启用 Profile 与 `ai_enabled` 设置。
- 截图的规则浪费基线由确定性触发器生成；条目计数为 0 表示该来源/任务范围尚无浪费识别批次，AI 诊断按钮不会生成逐条 findings/issues。
- WV2 已生成浪费点、问题、ECRS、5W 字段与待处理项，但没有保证全要素分类/5W2H覆盖，也未落实方法中的重复操作 A/B/C/D 时序判定、设备/检查节省 ≤10% 封顶及完整动作经济维度。
- 技能与旧项目辅助动素表对“检查(I)”的动素学标签不同；按用户裁决，AI 浪费输出不呈现动素学标签，故无需改变项目现行分类，也不改变检查的 RNVA 增值性。

## ⏸️ 当前卡点、缺失数据、风险

- 已完成分类口径裁决与 WV3 实现；未执行数据库迁移、生产 API 操作或用户数据写入。
- 用户已确认沿用既有决策：浪费识别页只呈现问题与分析依据；拟定措施与收益只在「改善闭环」展示和审核。已移除浪费页内联措施/估算展示。

## 📌 下一步优先动作（有序）

1. 完成 API 纯逻辑回归、Web typecheck/build/CSS 门禁及目标文件 diff 校验。
2. 保留历史批次与用户数据；WV3 已避免复用旧 prompt 成功批次；不运行会写 SQL Server 的集成脚本。
3. 若需生产发布或数据库操作，另行取得对应授权。

## ❓ 待人工确认口径

- 已裁决：仅展示 VA/RNVA/NVA，不显示动素学三分类。
- 用户已确认：浪费页不展示拟定方案/节省参考；统一在「改善闭环」审核。

## 📎 关联记忆文件

- [motion-analysis-improvement 技能](../../skills/motion-analysis-improvement/SKILL.md)
- [动作标准库勘误报告](../../deliverables/动作标准库勘误报告.md)
- [AiInsightService](../../app/api/src/modules/ai-insight/ai-insight.service.ts)
- [AiWasteService](../../app/api/src/modules/ai-waste/ai-waste.service.ts)
- [仅展示 VA/RNVA/NVA 决策](../decisions/2026-11-26-waste-analysis-va-only-display.md)
