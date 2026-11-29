---
tags: ["生产部署", "IIS", "ARR", "WEB_BASE_URL", "OIDC", "SMTP"]
status: superseded
date: 2026-11-28
source: handoff/03-开发记录.md
---

> 页面入口已由 [2026-11-29-keycloak-shared-entry-8092.md](2026-11-29-keycloak-shared-entry-8092.md) 更新为 `:8092`；本文件中的 `:8743` 仅保留为历史记录。

# 正式部署入口与地址

## 目标
记录正式发布所需的页面地址、代理入口、目标主机和告警邮件边界，避免把参数确认误当成部署授权。

## 可选方案
| 方案 | 说明 | 结论 |
|---|---|---|
| IIS/ARR 反代至本机 API，使用 HTTPS | 页面与 OIDC 回调使用同一主机和端口 | 采用 |
| 直接对外监听 API 或使用 HTTP | 不符合用户已确认的入口与协议 | 否决 |

## 最终选择
- 入口：IIS/ARR 反向代理到本机 API。
- 目标 Windows 主机：`172.26.2.203`。
- `WEB_BASE_URL`：`https://iame.ap.inalfa.local:8743`。
- OIDC 回调：`https://iame.ap.inalfa.local:8743/api/auth/oidc/callback`。
- SMTP：暂时只写日志，不配置收件人。

## 理由
按用户逐项确认的正式访问地址、主机、协议和邮件策略记录。

## 风险
目标主机上的 HTTPS 8743 绑定和 IIS/ARR 路由尚未现场验证；SMTP 邮件不会实际发送。

## 否选项
不擅自改用 HTTP、默认 443、其他主机或直连监听；不配置收件人，不发送测试邮件。

## 后续
以上参数确认不构成部署、重启或修改生产配置的授权；需另行授权后再执行现场核验与发布。
