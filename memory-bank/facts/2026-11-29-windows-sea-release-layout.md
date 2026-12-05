---
tags: ["windows-release", "SEA", "deployment", "credentials"]
status: draft
date: 2026-11-29
source: app/api/scripts/package-sea.mjs; app/api/packaging/部署与使用说明.md
---

## 结论

Windows SEA 发布包将程序与运行配置放在 `app/api/`，只分发 `.env.example`，以保持实际生产凭据仅存于服务器 `app/api/.env`。

## 原因

项目硬性要求生产凭据只存在于 `app/api/.env`；发布包需在不携带凭据的同时保留程序期望的工作目录。

## 判定

候选包与其 ZIP 已按该布局构建；目标服务器验收、代码签名及正式部署尚未完成。

【待人工审核：确认后改为 status: confirmed】
