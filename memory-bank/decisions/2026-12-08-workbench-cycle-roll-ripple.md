---
tags: ["分解工作台", "循环模板", "时间线编辑", "Roll", "Ripple"]
status: superseded
date: 2026-12-08
source: 用户确认；handoff/03-开发记录.md；app/web/src/workbench-timeline-edit.ts
---

> 已被 [跨手 Roll 与起点拖拽视口行为](./2026-12-08-workbench-cross-hand-roll-scroll.md) 替代。

# 分解工作台循环模板时间调整

## 目标
简化复用标准循环模板后重新切分动作时的相邻边界维护，降低手动逐段调整成本。

## 可选方案
| 方案 | 说明 | 结论 |
|---|---|---|
| 单独编辑当前片段 | 改起止点时由用户手动重调后续片段 | 否选，操作繁琐且容易出现间隙或重叠 |
| Roll + Ripple | 连续相邻边界使用 Roll；插入/删除使用 Ripple 位移后续片段 | 采用，边界关系明确且符合常见非线性编辑语义 |
| 自动重排整个循环 | 所有片段整体均分或按比例重新分配 | 否选，会改变未编辑片段时长，破坏人工确认过的节奏 |

## 最终选择
采用 Roll + Ripple 组合：止点调整仅在原本首尾相接的同手动作之间同步共享切点，并保持后一动作止点；当前循环中新增或删除动作时，对所有手别轨道的后续动作波纹位移。周期作业及其他循环不受影响。

## 理由
- Roll 只改变连续动作的共享边界，不吞并原本存在的间隙，也不改变后一动作的止点。
- Ripple 插入/删除只改变后续动作的绝对起点，保留其各自时长，减少逐片段维护。
- 既有动作时长由人工观察确认，故不自动均分或扩展整个循环。

## 风险
- 多手轨道的后续动作会同步位移，符合用户确认的范围，但可能影响原有跨手并行动作关系；需结合实际视频检查后提交。
- 插入空间不足时不自动延长循环，用户需调整循环止点或缩短新片段。
- 未在真实浏览器和实际工作数据上交互验收。

## 否选项
- 不自动把有间隙的同手动作吸附为连续片段。
- 不跨循环或移动周期作业。
- 不因 Ripple 插入自动改变循环止点。

## 后续
交互和实现细节见 `handoff/03-开发记录.md`、`app/web/src/workbench-timeline-edit.ts`；用户文档见 `app/web/src/pages/HelpPage.tsx`。官方编辑语义参考 [Adobe Premiere ripple edits](https://helpx.adobe.com/premiere/desktop/edit-projects/trim-clips/perform-ripple-edits.html) 与 [rolling edits](https://helpx.adobe.com/premiere/desktop/edit-projects/trim-clips/perform-rolling-edits.html)。
