---
tags: ["OIDC", "Keycloak", "生产部署", "IIS", "访问入口"]
status: current
date: 2026-11-29
supersedes: 2026-11-29-oidc-callback-endpoint.md
source: 用户确认 + Keycloak 接入指南
---

# 页面入口与 OIDC 回调共用 HTTPS 8092

## 目标

统一本系统的浏览器页面入口与 Keycloak OIDC 回调端口，并与已部署的其他应用区分。

## 可选方案

| 方案 | 说明 | 结论 |
|---|---|---|
| 页面与回调共用 `:8743` | 先前登记的地址 | 由本决策更新 |
| 页面与回调共用 HTTPS `:8092` | 指南建议的候选端口；尚须目标服务器查占用 | 采用为当前目标值，待现场验证 |
| 页面与回调共用 HTTP `:8092` | 与其他系统的 HTTP 入口相同 | 不采用；用户选择 HTTPS |

## 最终选择

- 页面入口目标：`https://iame.ap.inalfa.local:8092`。
- OIDC 回调目标：`https://iame.ap.inalfa.local:8092/api/auth/oidc/callback`。
- 这两个 URL 是目标配置，不表示页面已发布或端口已开通。目标主机 `172.26.2.203` 上的 8092 端口占用、证书与 IIS/ARR 绑定尚未核验。
- API 内部默认监听 `127.0.0.1:3001`；外部 HTTPS 8092 应由 IIS/ARR 转发到实际服务端口。

## 理由

- 用户提出页面入口也改用 `:8092`，与本轮确认的 HTTPS OIDC 回调共用端口。
- 参考指南将 8078、8090、8008 列为已有端口，并建议 8092；用户确认使用 HTTPS。

## 风险

- 若目标服务器 8092 已占用、证书不含 `iame.ap.inalfa.local` 或 IIS/ARR 未绑定，URL 不可用；需回到用户处确认替代端口。
- 之前的 `:8743` 页面入口尚未在目标服务器完成现场验证；本决策不代表部署已切换。

## 否选项

- 不继续把 `:8743` 当作当前目标页面入口。
- 不复用其他应用的 HTTP `:8090`。
- 不在目标服务器核验前宣称 HTTPS `:8092` 已可用。

## 后续

1. 在目标主机只读检查 8092 端口及现有 IIS HTTPS 绑定，确认域名证书有效。
2. 配置 IIS/ARR：外部 HTTPS 8092 到本机 API/SPA 实际监听端口；Node 仍仅监听回环。
3. 让 `WEB_BASE_URL`、`ORIGIN`、`AUTH_OIDC_REDIRECT_URI`、Keycloak Web Origin 与 Valid Redirect URI 均使用新入口。
4. 此决定不授权部署、服务重启、OIDC 启用或数据库写入。
