---
tags: [workbench, actor-kind, operation-mode, decomposition]
status: confirmed
---

# 分解工作台：取消「作业主体（人员/设备）」选择，主体由工位性质决定

## 选择
要素编辑区不再提供「人员 / 设备」单选。`actor_kind` 的唯一来源是任务-工位性质 `t_task_station.operation_mode`：

| 工位性质 | 要素主体 | 设备时间表达 |
|---|---|---|
| `person_only` | 人员 | 不允许设备区间 |
| `human_machine` | 人员 | 人员动作上叠加设备起止区间（`machine_enabled`） |
| `machine_only` | 设备 | 独立设备泳道，自有起止时间 |

旧数据主体与工位性质不一致时，保留「转为设备/人员动作」修正按钮，不提供反向切换。

## 理由
- 工位性质已在任务-工位处声明，编辑器再给一次选择等于制造两个事实来源，易出现同一工位既有人员要素又有独立设备要素。
- 下游（浪费识别、线平衡规划、VA/NVA 与 BOL 导出）都以单循环标准样本为前提，主体口径必须与工位一致。

## 风险
- 非任务上下文（`operationMode` 为空）下无法再创建独立设备要素；该场景本就不允许写入，暂无影响。
- 历史 `actor_kind=machine` 且工位为 `person_only` 的要素仍会被下游按设备处理，需提交时用修正按钮或落库脚本纠正。
