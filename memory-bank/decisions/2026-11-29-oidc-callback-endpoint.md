---
tags: ["OIDC", "Keycloak", "生产部署", "IIS", "回调地址"]
status: superseded
date: 2026-11-29
supersedes: 2026-11-28-production-deployment-endpoint.md
source: 用户确认 + 外部 ie-platform 接入 Keycloak 配置指南
---

> 已由 [2026-11-29-keycloak-shared-entry-8092.md](2026-11-29-keycloak-shared-entry-8092.md) 更新：页面入口与回调现拟共用 `:8092`。

# OIDC 回调入口与端口

## 目标

为 IE Motion Analysis System 确认与 Keycloak 登记一致的 HTTPS OIDC 回调地址，同时保留已确认的页面入口。

## 可选方案

| 方案 | 说明 | 结论 |
|---|---|---|
| 页面与回调共用 `:8743` | 2026-11-28 原记录；未区分页面入口与独立回调端口 | 由本决策更新 |
| 独立 HTTPS 回调 `:8092` | 指南列出的占用端口之外的候选；须在目标主机检查端口并配置 IIS/ARR | 采用为候选，待现场验证 |
| HTTP 回调 `:8092` | 与其他系统的 HTTP 模式一致 | 不采用；用户确认本系统选择 HTTPS |

## 最终选择

- 页面入口保持 `https://iame.ap.inalfa.local:8743`。
- OIDC 回调候选为 `https://iame.ap.inalfa.local:8092/api/auth/oidc/callback`。
- 8092 仅为配置建议，须先在目标 Windows 主机 `172.26.2.203` 检查端口占用并确认 IIS/ARR 绑定；未核验前不得视为已部署或已在 Keycloak 登记。

## 理由

- 用户说明其他系统使用 `http://iame.ap.inalfa.local:8090/api/auth/oidc/callback`，希望本系统使用不同端口。
- 参考指南将 8078、8090、8008 列为已有端口，并提出 8092 作为候选；用户确认本系统回调使用 HTTPS。
- 应用当前默认监听 `127.0.0.1:3001`，外部回调端口需由 IIS/ARR 转发至实际应用监听端口。

## 风险

- 目标服务器端口占用和现有 IIS/ARR 绑定尚未现场核验；若 8092 已占用，必须重新确认端口并更新登记。
- 页面入口与回调使用不同端口，需分别配置和验证 DNS、证书绑定、IIS 站点及 ARR 规则。

## 否选项

- 不把其他系统的 HTTP `:8090` 直接复用到本系统。
- 不继续沿用旧记录的同端口回调 `:8743`。
- 不在目标服务器现场核验前声称 `:8092` 已可用。

## 后续

1. 在目标主机核验 8092 未占用，并配置 HTTPS IIS 绑定及 ARR 到本机 API。
2. 让 Keycloak `Valid Redirect URIs` 与部署环境 `AUTH_OIDC_REDIRECT_URI` 逐字一致。
3. 生产启用 OIDC 前另行取得书面授权；本决策不授权部署、重启或数据库写入。
