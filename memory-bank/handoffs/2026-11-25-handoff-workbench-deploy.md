---
tags: ["我的工作台", "上线交接", "任务权限", "周报"]
status: pending
date: 2026-11-25
source-agent: Copilot SDK
target-agent: 下一个接手 Agent
---

# 交接单：我的工作台上线准备

## 项目目标

将 T56 已完成的“我的工作台”实现安全地交接到上线准备阶段；代码实现、隔离验证和已获批的数据库迁移均已完成，服务器配置、应用发布和真实邮件投递尚未执行。

## ✅ 已完成 & 已确认事实

- 工作台按当前用户可见范围汇总任务、待办及可访问工位；任务成员权限不会扩大工位 ACL。
- 成员管理、工作台分页/搜索/待办、登录默认入口、默认关闭的周报订阅已实现。
- 用户确认周报只纳入具有明确截止日期的待办；不把任务周期结束日当作截止日期。
- `t_task_member` 已获准加入白名单并编写实体/幂等迁移代码；用户随后明确授权生产迁移，本次已成功执行 `npm run migrate:prod`。
- 只读核验通过：任务成员表、成员索引、任务与用户两个外键，以及 `t_user` 的三个周报字段均存在。
- API/Web typecheck 与 build、`npm run ops:db-scope-check`（36 张白名单表）、CSS 类名门禁，以及 `task-lifecycle`、`analysis-task-snapshot`、`improvement-cases` 三套隔离回归均通过。
- 任务实现细节见 [tasks.service.ts](../../app/api/src/modules/decomposition-tasks/tasks.service.ts)、[task-digest.service.ts](../../app/api/src/modules/decomposition-tasks/task-digest.service.ts)、[MyWorkbenchPage.tsx](../../app/web/src/pages/MyWorkbenchPage.tsx)；验证和状态见 [开发记录](../../handoff/03-开发记录.md) 与 [任务看板](../../handoff/02-任务看板.md)。

## ⏸️ 当前卡点、缺失数据、风险

- 正式部署服务器尚未配置可访问的 `WEB_BASE_URL`；应用发布/重启不在本次授权范围内。
- 真实邮件投递尚未验证；正式服务需能从内网访问 SMTP `172.19.253.10:25`。不得在代码、日志或交接中写入数据库口令或其他秘密。
- 本次获批迁移已完成；未来额外的生产 DDL/DML 仍须遵循 `CLAUDE.md` 与相应授权，不得把本次授权扩展到其他变更。

## 📌 下一步优先动作（有序）

1. 获取用户/部署负责人提供的正式 `WEB_BASE_URL`，仅配置在部署环境，不提交秘密或环境凭据。
2. 按正式发布流程部署/重启应用；本次只完成数据库迁移，未执行应用发布、重启、`seed` 或手工 SQL。
3. 部署后验证工作台的任务/工位隔离和用户自助订阅；确认服务器网络可达内网 SMTP 后，再做受控邮件投递验证。
4. 完成上线准备后更新 T57 状态，并将本交接单改为 `done`。

## ❓ 待人工确认口径

- 提供正式环境可访问的 `WEB_BASE_URL`。
- 后续若需增加其他生产数据库变更，仍需按 `CLAUDE.md` 获取对应授权；本次授权仅用于本次已执行的迁移。

## 📎 关联记忆文件

- [工作台权限隔离事实草稿](../facts/2026-11-25-task-workbench-scope.md)
- [任务版本 S3→S4 交接](2026-11-25-handoff-s3-to-s4.md)（独立任务，当前状态为 claimed）
- [T4 冒烟基线交接](2026-11-22-handoff-smoke-baseline.md)（独立 pending，本次不接手）
