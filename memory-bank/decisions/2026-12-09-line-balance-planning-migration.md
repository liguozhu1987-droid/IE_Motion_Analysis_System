---
tags: ["Line Balance", "Database Migration", "CN_AME"]
status: confirmed
date: 2026-12-09
---

## 目标

处理规划页因 SQL Server 返回 `Invalid object name 't_line_balance_plan'` 而无法加载方案列表的问题。

## 可选方案（表格：方案 / 说明 / 结论）

| 方案 | 说明 | 结论 |
|---|---|---|
| 在应用启动时自动建表 | 让应用绕过发布迁移流程创建表 | 否决 |
| 按项目迁移流程建表 | 对已批准的 CN_AME 目标执行幂等 `migrate:prod` | 采纳；用户明确授权 |
| 直接运行手工 SQL/seed/部署 | 不属于本次建表授权 | 未执行 |

## 最终选择

用户明确授权后，在当前 `app/api/.env` 配置的 `CN_AME` 运行 `npm --prefix app/api run migrate:prod`。命令成功，输出 49 条 DDL、46 个索引和 124 项存量升级完成。随后只读查询 `sys.tables`，确认 `t_line_balance_plan`、`t_line_balance_plan_op`、`t_line_balance_plan_item`、`t_line_balance_plan_dependency` 均存在。

## 理由

- 缺表错误说明请求使用的数据库 schema 未包含规划表；遵守生产 `synchronize=false`，由既有幂等迁移建立表结构。
- 迁移前后 `ops:db-scope-check` 通过，限定目标为项目批准的 CN_AME 与 47 表白名单。

## 风险

- 截图所用 API 实例若连接到与当前 `.env` 不同的数据库，仍可能报缺表；需核对运行实例 `DB_HOST`/`DB_NAME`。
- 本次没有部署前端/后端代码或重启 API；本地的规划缺表友好提示及任务图表布局变更尚未部署。

## 否选项

- 不启用 TypeORM `synchronize`，不改数据库白名单，不跨库操作。
- 本次未运行 seed、手工 SQL、API 重启或应用部署。

## 后续

- 刷新规划页确认能否加载方案列表；若仍失败，先核对页面所用 API 连接目标。
- 部署规划错误提示与任务 Line Balance 图表 UI 变更需另行授权。
