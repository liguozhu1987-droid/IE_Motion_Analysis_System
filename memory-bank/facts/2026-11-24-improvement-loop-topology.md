---
tags: ["改善闭环","页面职责","模块隔离","链路拓扑","草稿"]
status: draft
date: 2026-11-24
source: docs/IE分析改善闭环链路梳理与优化建议.md; handoff/02-任务看板.md T43
---

# 五页面改善链路现状拓扑（2026-11-24 评审结论 · 待人工确认）

## 一句话结论

五个页面不是一条链，而是**三条平行生产者线 + 两套闭环 + 4 个 `t_improvement` 直写入口**；功能不缺，乱在「新闭环（Case）已建好但旧通道没拆」。

## 原子结论（索引卡片，正文见 source）

- 页面形态：同一工位 5 步页签（①分析结果 ②浪费识别 ③AI建议 ④改善闭环=CasesPage ⑤改善对比），另有顶栏全局页「改善任务」。权威指针：`app/web/src/components/StationTabs.tsx:9-25`。
- 三条生产者线：规则候选（不落库）/ ai-waste / ai-suggest；后两者按模块隔离铁律**零互相 import**，只在 `improvement-cases` 经 promote/from-rule 汇合。
- **AI 建议与识别出的浪费无 ID 级关联**：`ai-suggest` 的 `loadStationContext` 输入＝`analyzeStationAtVersion` 要素 + 规则引擎 `analysis.wastes`，不读 `t_ai_waste_finding`；`t_ai_suggestion` 仅 `waste_type`+`element_ids`。弱关联仅可由同版本 + waste_type + element_ids 交集推导。
- 4 个 `t_improvement` 写入口：`suggestions.adoptCandidates` / `ai-suggest.adopt` / `ai-waste.settle`（前端已无 UI）/ `improvement-cases.review`（唯一带 `case_id`）。
- 6 处断链：规则候选无溯源 ID（E15 未修）、`issue.finding_id` 恒 null、`settle` 写空 `element_ids`、`ai_suggestion_id` 三义混用、verify 与 compare 两套效果验证并行、对象敏感确认靠 desc 文本标记。
- 5W 分析散三处：② 前端派生 5W2H 表（只提问不产措施）/ ③ 后端 `five_w` 已生成但前端不展示 / ④ 5W1H 补全编辑。
- 「进入浪费识别即见 failed / This operation was aborted」根因链：LLM 网关 `AbortController` 30s 超时 → 批次 failed 持久化 → `GET /ai-waste/latest` 命中历史失败批次 → 前端直显英文 error。**abort 在服务端**，前端 `request()` 无超时与此无关，勿修错层。
- **级联失效（主理人复核补遗）**：`AiWastePage.tsx:279` 的 `w2hRows` 由 `findings` 派生、`:599` 仅 `length>0` 才渲染 5W2H 表；`:274` 的 `activeEls` 来自独立 `GET /analysis`。故识别失败时 5W2H 表被隐藏、措施链路无输入，但动素增值分析表照常显示——用户 4 个现象是同一条因果链。

## 待人工确认

- 本条为 **draft**，结论用于 2026-11-24 评审，尚未经用户确认，不得作为口径源。
- 与 T37/T38/T41（同日已落地的职责收敛）存在方向冲突，尤以「动素增值分析归①还是留②」为甚；按 AGENTS.md §0 已停止自行推断，交用户裁决。
- 唯一业务口径源仍为 `handoff/明细/project_memory/business_rules.md`；本卡只作索引，不复制正文。
