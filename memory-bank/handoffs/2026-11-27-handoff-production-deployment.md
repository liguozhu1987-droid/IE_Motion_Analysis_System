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
- 2026-11-29：已从当前工作区构建 Windows SEA v1.0.1 候选包，位于 `deliverables/IE-Platform-v1.0.1/` 和同名 ZIP；包内不含实际 `.env`，只随包交付两份已登记手工 SQL，不自动执行迁移。SEA 版本自检通过，详见 T89 与开发记录。
- 用户已确认 IIS/ARR 反向代理到本机 API，目标 Windows 主机 `172.26.2.203`，协议 HTTPS。
- 2026-11-29 用户确认正式页面入口为 `https://iame.ap.inalfa.local:8092`，OIDC 回调为 `https://iame.ap.inalfa.local:8092/api/auth/oidc/callback`。现场只读检查发现服务器本机 8092 无监听、IIS 无对应 HTTPS 绑定；客户端 DNS 指向 `172.26.2.203`，客户端 TCP 8092 失败、8443 成功。尚未修改 IIS、证书或防火墙。
- 用户提供 Keycloak Discovery JSON：issuer 为 `https://iame.ap.inalfa.local:8443/realms/inalfa/`，Client ID 为 `ie_motion_prod`，准入组为 `app-ie`；尚未在 Keycloak 管理控制台或目标服务器 `.env` 上独立核验。
- 已按本系统 SEA、实际 issuer/Client ID 和现场 8092 检查结果修订外部统一身份认证项目的 IIS/ARR 新手手册 `docs/ie-platform-iis-arr-setup.md`；该外部文件当前未跟踪，详见本次开发记录。
- SMTP 暂时只写日志、不配置收件人；用户于 2026-11-28 另行授权正式部署，但排障与发布范围卡点仍未解除。

## ⏸️ 当前卡点

- 用户已于 2026-11-28 明确授权正式部署/重启及部署环境配置修改；授权不含数据库写入/迁移或生产冒烟测试。
- `npm run ops:db-scope-check` 通过；目标机当前缺少 8092 HTTPS 绑定，尚未完成 IIS/ARR 配置或客户端端到端验收。
- 先前记录的 109 个已跟踪文件变更不再代表当前状态：当前 HEAD 为 `9d71d8a`；SEA 包含本轮未提交的发布硬化改动，manifest 标记 `source_worktree=modified`，不能将其误认为仅由 commit 构建。
- 发布包未代码签名，postject 报告可执行文件签名已被修改；Node v24.11.1 的本机自检通过，但目标 Windows Server 兼容性尚未现场验收。
- 2026-11-29 对照代码：仓库 `app/api/.env` 的 OIDC 开关为 false；用户已确认后续按实际 Keycloak Client 测试 OIDC 自动建档，但目标服务器运行时配置和 Keycloak Client/group 当前值仍需实际核验。
- 用户已继续服务器部署准备并要求先完善 IIS/ARR 指导手册；本轮仅修改文档，未对目标服务器执行配置。
- 本机未监听 3001/5173，未检测到 W3SVC。
- SMTP 收件人未配置；生产告警按用户选择仅写日志。

## 📌 下一步

1. 由授权人员对候选 exe 执行组织代码签名，并核验签名与 ZIP SHA-256。
2. 由有权限的管理员按 IIS/ARR 手册配置并核验 HTTPS 8092 绑定、SNI/证书、ARR 转发目标与获批的防火墙来源范围；不得开放 3001。确认目标 Windows Server 对 Node v24 SEA 可执行文件兼容。
3. 由用户明确恢复部署后，按批准范围配置部署环境 `WEB_BASE_URL`、HOST 与服务身份（不提交凭据），再发布候选包。
4. 按上线授权范围验证 `/api/health`、首页、静态资源和 API 反代；不得执行未授权的数据库迁移/写入或生产冒烟测试。
5. Keycloak 接入另按 `handoff/明细/project_management/todo.md` §八处理；先确认 client/group、身份映射及自动建档策略，再取得启用 OIDC 的书面授权。当前 OIDC state/OTK 仅支持单 API 实例。

## ❓ 待人工确认

- 哪个分支/commit 或变更集合是本次正式发布范围。
- Keycloak 管理控制台中的 `ie_motion_prod` 回调、Secret 与 `groups` ID Token claim 是否和用户提供的信息一致；不在聊天中索取或记录 Secret。
