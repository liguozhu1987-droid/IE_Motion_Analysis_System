---
tags: ["生产部署", "IIS", "ARR", "WEB_BASE_URL", "SMTP"]
status: claimed
date: 2026-11-27
source-agent: Copilot SDK
target-agent: 下一个接手 Agent
---

## 项目目标

安全完成生产应用发布：部署已构建的 API/Web 产物，按正式主机收口 IIS/ARR 或直接监听口径，验证健康、登录、页面和告警环境。

## ✅ 已完成

- 已完成生产 API/Web 构建。
- 已通过数据库范围校验和启动配置自检；启动自检唯一 warn 为 SMTP 收件人未配置。
- 未执行生产数据库写入、迁移、IIS 重启、服务启动或正式邮件发送。
- 用户已确认 IIS/ARR 反向代理到本机 API，目标 Windows 主机 `172.26.2.203`，协议 HTTPS。
- 2026-11-29 用户拟将正式页面入口调整为 `https://iame.ap.inalfa.local:8092`，OIDC 回调为 `https://iame.ap.inalfa.local:8092/api/auth/oidc/callback`；8092 尚未在目标主机确认空闲或配置 IIS/ARR。此前记录的页面入口 `:8743` 已由本轮用户请求更新，不能视为当前目标值。
- SMTP 暂时只写日志、不配置收件人；用户于 2026-11-28 另行授权正式部署，但排障与发布范围卡点仍未解除。

## ⏸️ 当前卡点

- 用户已于 2026-11-28 明确授权正式部署/重启及部署环境配置修改；授权不含数据库写入/迁移或生产冒烟测试。
- `npm run ops:db-scope-check` 通过；对 `https://iame.ap.inalfa.local:8743/api/health` 的只读请求连接超时，当前执行环境无法核验 HTTPS 8743 绑定或 IIS/ARR 路由。
- 当前工作区 `git diff --stat` 显示 109 个已跟踪文件变更（约 9,947 行新增、2,475 行删除），另有大量未跟踪文件及多个尚未审查的功能/迁移改动；不能将当前整体 build 当作 AIS-P0-2 的单项发布包。
- 2026-11-29 对照 Keycloak 指南与代码：应用 OIDC 能力已实现，仓库 `app/api/.env` 的开关为 false；目标服务器运行时配置及 Keycloak client/group 是否已建立未现场核验。用户本轮询问规划，不构成启用 OIDC 或写生产数据库的授权。
- 用户决定暂停部署，先整理并审查发布范围；恢复目标主机访问且确认可发布内容后再继续。
- 本机未监听 3001/5173，未检测到 W3SVC。
- SMTP 收件人未配置；生产告警按用户选择仅写日志。

## 📌 下一步

1. 整理并审查工作区，确认可发布的分支/commit 或变更范围；不可直接发布当前未审查的整体工作区。
2. 从可访问目标主机的环境只读核验 HTTPS 8743 绑定、IIS/ARR 站点与本机 API 代理目标。
3. 保持既有授权范围，配置部署环境 `WEB_BASE_URL` 与 HOST（不提交凭据），发布经确认的 API/Web 产物并按授权重启。
4. 验证 `/api/health`、OIDC 回调、登录、首页、静态资源和 API 反代；不执行数据库迁移/写入或生产冒烟测试。
5. Keycloak 接入另按 `handoff/明细/project_management/todo.md` §八处理；先确认 client/group、身份映射及自动建档策略，再取得启用 OIDC 的书面授权。当前 OIDC state/OTK 仅支持单 API 实例。

## ❓ 待人工确认

- 哪个分支/commit 或变更集合是本次正式发布范围。
- 目标主机访问路径恢复后，HTTPS 8743 绑定和 IIS/ARR 路由是否与已确认参数一致。
