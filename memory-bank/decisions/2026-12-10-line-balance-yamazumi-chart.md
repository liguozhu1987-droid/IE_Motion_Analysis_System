---
tags: ["产线平衡", "Yamazumi", "图表"]
status: draft
date: 2026-12-10
---

## 目标

让人员负荷、工位 CT、设备时间、瓶颈和 Takt 的关系能用传统平衡柱形图直观比较，同时不混淆并行设备时间与人员等待。

## 可选方案

| 方案 | 说明 | 结论 |
|---|---|---|
| 保留窄条形负荷卡片 | 紧凑，但缺少连续刻度、分类堆叠与可读的时间对照 | 否决 |
| 人员/工位都按类别堆叠 | 视觉统一，但会把并行类别时间误读为工位 CT | 否决 |
| 人员按类别堆叠，工位 CT 与 Machine 分列，共用时间轴 | 保留 Yamazumi 的负荷比较，同时准确表达工位 CT 和独立设备时间 | 采用 |

## 最终选择

- 人员柱按 Work、Machine、Walk、Wait 堆叠；实际 Wait 使用红色，补偿至瓶颈的平衡损失用红色斜纹区分。
- 工位图以工位 CT 为主柱，Machine 作为独立柱；共用秒/件纵轴，不将 Machine 叠加进 CT。
- 两图共享刻度与网格，标出瓶颈线和 Takt 线，并展示线平衡率、瓶颈对象、Takt、瓶颈/Takt 及分类数值表。

## 理由

- Lean Enterprise Institute 的 Operator Balance Chart 说明：各作业人员用垂直柱对照 Takt，柱内用按作业时间比例堆叠的小块表示各作业要素；Takt 定义为可用生产时间除以客户需求。
- 该表达方式同时满足人员负荷比较、瓶颈识别、时间基准读取与精确数据查阅。
- 工位分类时间可能并行，类别合计不等于工位 CT；自主 Machine 不应误读为额外人员负荷或 CT。

## 风险

- “补偿至瓶颈”是平衡损失，不等同于实际 Wait；图例与数值表必须区分两者。
- 工位 Machine 仅作独立参考；不得将其与工位 CT 相加或改变 CT 口径。
- 当前仅完成本机实现与合成数据视觉检查，实际方案仍需用户验收。

## 否选项

- 将并行 Machine 叠加进工位 CT。
- 用不透明实心红柱同时表示实际 Wait 与平衡损失。
- 以图代替精确表格数据。

## 后续

- 以目标任务确认图表标签、负荷比例与设备值显示；若业务口径需调整，先人工确认再修改本决策。

## 参考来源

- [Lean Enterprise Institute — Operator Balance Chart](https://www.lean.org/lexicon-terms/operator-balance-chart/)
- [Lean Enterprise Institute — Takt Time](https://www.lean.org/lexicon-terms/takt-time/)
- [ACSCO — Yamazumi Charts](https://www.acsco.com/yamazumi/)
