---
tags: [line-balance, machine-only, operator-assignment, schema]
status: draft
date: 2026-12-13
source: app/api/src/modules/line-balance-planning/line-balance-planning.service.ts
---

# 纯设备规划项的无 OP 表示

## 目标
纯设备工位的 Machine 项计入工位 CT，但不关联任何人员 OP；不为此修改数据库结构。

## 可选方案
| 方案 | 说明 | 结论 |
|---|---|---|
| 将 `op_code` 改为可空 | 语义明确，但需数据库迁移并扩大变更范围 | 否选 |
| 继续绑定 OP、仅排除人员负荷 | 计算与分配界面继续矛盾，也可能生成错误 OP 顺序依赖 | 否选 |
| 用空字符串表示无 OP | 兼容当前 `NOT NULL` 列；服务端按工位模式归一，前端不提供 OP 操作 | 采用 |

## 最终选择
纯设备工位的计划项以 `op_code=''` 表示无 OP。已存在的机器 OP 绑定在详情投影时清空；对应的占位 OP 角色不再返回，除非该角色仍承担人员作业。

## 理由
不引入 DDL 或生产迁移；操作模式仍从任务工位快照显式读取，不从动作描述推断。

## 风险
空字符串语义依赖工位模式与应用层校验；后续 OP 汇总、依赖、导出代码不得把空值当作真实人员编号。

## 否选项
不得用 `OP00`、虚构人员或动态描述推断替代无 OP 状态。

## 后续
代码与专项回归已落地；此记录为 draft，待人工审核。
