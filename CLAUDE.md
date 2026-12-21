# CLAUDE.md · IE Motion Analysis System

> 本文件是**最高优先级的项目硬性规则**。与 `AGENT必读.md`、`deliverables/*`、`docs/*` 或任何历史说明冲突时，以本文件为准。
> 生效日期：2026-11-20。修改本文件必须由用户明确书面同意。

---

## 1. 数据库操作硬性规则（生产环境）

### 1.1 唯一允许的连接目标

| 项 | 值 |
|---|---|
| SQL Server 地址 | `IRSCNYTFINEREPORT.ap.inalfa.local` |
| 端口 | `1433` |
| 数据库 | `CN_AME` |
| 登录账号 | `publicUser` |
| 口令 | **只允许存放在 `app/api/.env`（已在 gitignore 中）**；禁止写入 `CLAUDE.md`、`AGENT必读.md`、`.env.example`、代码、日志、提交记录、聊天记录或任何受版本控制的文件 |
| 连接方式 | `DB_TYPE=mssql`、`DB_ENCRYPT=false`（内网） |

### 1.2 写入/建表范围（DDL + DML）

**只允许**在 `CN_AME` 数据库内、对下列 **50 张本系统表**执行建表、改表、写入、删除：

```
t_tenant                 t_user                    t_role
t_permission             t_user_role               t_role_permission
t_refresh_token          t_password_reset          t_rule_set
t_project                t_line                    t_station
t_station_collaborator   t_line_share              t_element
t_improvement            t_video_asset             t_video_derivative
t_ai_task                t_ai_suggestion_batch     t_ai_suggestion
t_ai_custom_dict         t_ai_setting              t_ai_llm_profile
t_ai_waste_batch         t_ai_waste_finding        t_ai_waste_issue
t_ai_waste_kb            t_ai_usage_event          t_audit_log
t_decomposition_task     t_task_station            t_batch_export_record
t_decomposition_segment
t_ai_feedback_pattern
t_improvement_case
t_task_member
t_cycle_template           t_cycle_template_element   t_cycle_observation
t_ai_waste_analysis_set    t_ai_waste_analysis_item
t_system_feedback
t_line_balance_plan       t_line_balance_plan_op
t_line_balance_plan_item  t_line_balance_plan_dependency
t_line_balance_route_node  t_line_balance_route_edge  t_line_balance_station_capacity
```

> 2026-11-20 经用户书面同意，由 30 张扩为 33 张：新增 `t_decomposition_task`（分解任务主表）、`t_task_station`（任务-工位关联）、`t_batch_export_record`（批量导出留档）。三者由 Phase 2/3 任务归属与批量导出功能引入（`migrate.ts:419/448/468`）。
> 2026-11-23 经用户书面同意，由 33 张扩为 **34 张**：新增 `t_ai_feedback_pattern`（AI 否决反馈模式聚合）。
> 2026-11-23 经用户书面同意，由 34 张扩为 **35 张**：新增 `t_improvement_case`（改善闭环统一 Case：VA/浪费依据 → 5W1H → ECRS/动作经济措施 → 审核 → 实施 → 实际节省）。`producer` 仅作来源标签；`element_source=mixed` 禁止写入本表。
> 2026-11-25 经用户书面同意，由 35 张扩为 **36 张**：新增 `t_task_member`（任务负责人/成员关系与角色，支持任务级访问隔离）。
> 2026-11-26 经用户书面同意，由 36 张扩为 **39 张**：新增 `t_cycle_template`、`t_cycle_template_element`、`t_cycle_observation`，支撑同一视频多循环观察与模板复用。
> 2026-11-27 经用户书面同意，由 39 张扩为 **41 张**：新增 `t_ai_waste_analysis_set`、`t_ai_waste_analysis_item`，用于跨浪费识别批次维护人工采纳的分析集；生产迁移/部署仍需另行授权。
> 2026-12-07 经用户书面同意，由 41 张扩为 **42 张**：新增 `t_system_feedback`，用于租户隔离的问题/建议收集、管理分诊与脱敏 Agent 导出；生产迁移/部署仍需另行授权。
> 2026-12-08 经用户书面同意，由 42 张扩为 **43 张**：新增 `t_decomposition_segment`，用于同一工位版本下多个独立视频作业段的定义与归属；本次授权仅用于白名单登记和后续代码/迁移设计，不包含生产迁移、数据库写入或部署授权。
> 2026-12-09 经用户书面同意，由 43 张扩为 **47 张**：新增 `t_line_balance_plan`、`t_line_balance_plan_op`、`t_line_balance_plan_item`、`t_line_balance_plan_dependency`，用于租户隔离的任务级产线平衡规划方案、OP 角色、作业分配与工序依赖；本次授权包含本地功能开发和白名单更新，不包含生产迁移、数据库写入或部署授权。
> 2026-12-20 经用户书面同意，由 47 张扩为 **50 张**：新增 `t_line_balance_route_node`（工序节点）、`t_line_balance_route_edge`（显式前置边）、`t_line_balance_station_capacity`（工位产能/设备/夹具约束），用于显式优先图与资源层校验；同时登记 `t_line_balance_plan_item` 新列 `route_node_id` 与 `t_line_balance_plan` 唯一索引 `uq_line_balance_plan_version (tenant_id, task_id, version_no)`。本次授权**只包含白名单登记**，不包含生产迁移、数据库写入或部署。

**禁止**：

- 对任何**其他数据库**执行 `CREATE / ALTER / DROP / TRUNCATE / INSERT / UPDATE / DELETE / MERGE`。
- 对 `CN_AME` 内**上述 50 张表以外**的任何表执行写入或 DDL（包括 `CN_AME_SSO_*`、CMC 表、任何第三方表）。
- `CREATE DATABASE`、`ALTER DATABASE`、`DROP DATABASE`、`USE <非 CN_AME 库>`。
- 链接服务器、`OPENROWSET`、`OPENQUERY`、`xp_cmdshell`、`sp_addlinkedserver`。
- 通过动态 SQL / 变量拼接绕过上述限制。
- 新增数据表：**必须先更新本文件的白名单并经用户书面同意**，否则不得落地。

### 1.3 只读例外（明确授权）

以下访问**只允许 SELECT，永远禁止任何写/DDL**：

| 对象 | 用途 | 限制 |
|---|---|---|
| `CMC.dbo.factories`、`CMC.dbo.production_lines`、`CMC.dbo.cbco_records`、`CMC.dbo.project_line_allocations` | CMC 产能系统集成：工厂/产线/项目/分配关系 | 同实例跨库只读；失败时降级，不得伪造数据、不得回写 CMC |
| `CN_AME_SSO_User`、`CN_AME_SSO_UserMap` | 统一身份认证映射 | 仅在 `AUTH_OIDC_ENABLED=true` 时读取；默认关闭；**只读** |
| `CN_AME` 内的 `sys.*` 系统目录 | 幂等建表/升级的存在性判断 | 只读元数据，不得改写 |

> CMC 只读是本项目**唯一**的跨库访问例外。除上表外，数据库代码中不得出现任何其他 `库名.schema.表名` 形式的三段式引用。

### 1.4 凭据与最小权限

- `publicUser` 若在服务器上拥有超出 `CN_AME` 的权限，**应用层仍不得使用**；权限宽不等于操作许可。
- 建表需要 `CN_AME` 内的 DDL 权限；若 `publicUser` 无此权限，停下来找 DBA 在 `CN_AME` 内授权，**不得换用其他库或其他账号绕过**。
- 口令轮换后只改 `app/api/.env`；禁止把新口令同步进任何文档。
- 一旦口令进入受版本控制的文件或日志，视为泄露，必须立即轮换并向用户报告。

### 1.5 布署与升级的强制流程

1. `npm run migrate:prod`（只创建/升级上述 50 张表，幂等）。
2. 手工执行 `deploy/sql/manual/2026-11-06-auth-sso.sql`（只改 `t_user` / `t_refresh_token`）。
3. 手工执行 `deploy/sql/manual/2026-11-06-video-retention.sql`（只改 `t_video_asset`）。
4. 手工执行 `deploy/sql/manual/2026-12-20-line-balance-route-graph.sql`（目标表：`t_line_balance_route_node`、`t_line_balance_route_edge`、`t_line_balance_station_capacity`、`t_line_balance_plan_item`（新增列 `route_node_id`）、`t_line_balance_plan`（唯一索引 `uq_line_balance_plan_version`）；可回滚，见文件 `-- >>> DOWN` 段；与 `migrate.ts` 的 DDL/MIGRATIONS/INDEXES 严格对齐）。
5. `npm run seed`（只写上述 50 张表）。
6. 任何新增 SQL 脚本必须放在 `deploy/sql/manual/` 并在本文件登记其目标表。

### 1.6 强制校验

提交或部署前必须执行：

```bash
npm run ops:db-scope-check
```

该脚本会检查：

- `migrate.ts` 与手工 SQL 中出现的建表/写表语句是否全部命中 50 张白名单；
- 是否存在跨库写、`CREATE/ALTER/DROP DATABASE`、`USE` 其他库、链接服务器/`OPENROWSET` 等；
- `app/api/.env` 在生产模式下是否确实指向 `CN_AME@IRSCNYTFINEREPORT.ap.inalfa.local`、账号 `publicUser`。

校验失败 = 禁止部署；不得以“只是测试”“只是临时”为理由跳过。

---

## 2. 代码与运行约束（与数据库规则相关）

- 生产 `NODE_ENV=production` 时 TypeORM `synchronize=false`：表结构只能来自 `migrate.ts` 与手工 SQL，**禁止靠同步自动建表**。
- 生产数据库连接配置一律来自 `app/api/.env`；代码中不得硬编码其他 SQL Server 地址/库名/账号。
- 任何新增实体必须先落 `migrate.ts` 的幂等 DDL、加入 50 表白名单、再更新本文件；三者缺一不可。
- CMC 查询保持 SELECT-only；不得引入 CMC 的物化同步表（会形成跨库写）。
- 不启用 OIDC 时不读取 `CN_AME_SSO_*`；启用 OIDC 需先取得用户书面同意，并确认只读。

---

## 3. 已知与本规则相关的实现事实

- `migrate.ts` 不包含 `t_user.auth_source`、`t_refresh_token.source`、`t_video_asset` 的 5 个保留列；这些列由 1.5 的两个手工 SQL 补齐。**只跑 migrate 会导致登录和视频模块失败。**
- 默认 `DB_NAME` 在代码中是 `IEPlatform`，不是 `CN_AME`；因此 `.env` 必须显式写 `DB_NAME=CN_AME` 与上面的地址/账号。
- 代码启动时会预热 `CMC.dbo.factories`；CMC 不可达只 warn，不阻塞启动。该查询属于 1.3 允许的只读例外。
