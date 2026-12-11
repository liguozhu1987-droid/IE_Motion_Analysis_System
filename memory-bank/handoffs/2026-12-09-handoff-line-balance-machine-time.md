---
tags: ["产线平衡规划", "设备自主运行", "时间类别"]
status: done
date: 2026-12-09
source-agent: Copilot SDK
target-agent: 下一位接手 Agent
---

# 产线平衡规划设备时间口径已裁定

## 项目目标

完成规划 WCT 作业时间类别自动匹配，并明确新录入的设备自主运行区间是否进入规划 WCT/工位 CT。

## ✅ 已完成 & 已确认事实

- 规划类别可复用生效 `motion_standard.time_bucket` 自动映射；`manual` 对应 Work，walk 对应 Walk，wait 对应 Wait；历史“机器自动”类型继续兼容映射为 Machine。
- Wait 来源状态为空时按已确认口径默认“可离岗”。
- 用户已确认新录入设备自主运行区间继续仅作辅助明细，不进入规划 WCT/CT。
- 本轮实现只自动匹配动作类别与旧草稿空类别投影；没有把显式设备区间写入规划项或改变排程依赖。

## ⏸️ 当前卡点、缺失数据、风险

- 批量导出侧的时间类别接入尚未实施。

## 📌 下一步优先动作

1. 保持设备区间仅为辅助明细，不生成规划 Machine 项或增加规划 CT。
2. 继续完成 T169 批量导出侧接入，并保持人员时间类别自动匹配。

## ❓ 待人工确认口径

- 已裁定：新录入设备自主运行区间不进入规划 WCT/CT；未来扩展需另行确认。

## 📎 关联记忆文件

- [设备并行明细展示与工时边界](../decisions/2026-12-09-machine-parallel-detail-export.md)
- [规划设备时间范围决策](../decisions/2026-12-09-line-balance-machine-time-scope.md)
- [WCT 作业分配 UI 决策草稿](../decisions/2026-12-09-line-balance-wct-assignment-ux.md)
- [设备时间实施计划](../../handoff/明细/project_management/2026-12-09-workbench-machine-time-plan.md)
