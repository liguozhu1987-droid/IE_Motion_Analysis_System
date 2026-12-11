---
tags: ["BOL", "WCT", "SOS", "产线平衡规划"]
status: draft
date: 2026-12-09
source: "standard_format/BOL Template v01 20201015.xlsx; app/api/src/modules/batch-export/bol-template-workbook.ts; handoff/03-开发记录.md"
---

结论：BOL 的 WCT/SOS 可作为 OP—工位作业分配和双视角线平衡规划的结构参考，但当前导出按工位顺序合成 OP、站点 CT 以工时求和且 Assembly/Bonding 图表存在固定范围或 `#REF!`，不能直接视为系统可用的并行排程模型。

判定：新规划应基于独立方案数据重建人员/工位视图与并行时间计算，不能修改已确认动作分解或照搬模板公式。

【待人工审核：确认后改为 status: confirmed】
