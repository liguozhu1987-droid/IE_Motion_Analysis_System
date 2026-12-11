---
tags: ["Windows发布", "SEA", "可执行程序", "版本"]
status: draft
date: 2026-12-10
source: app/api/scripts/package-sea.mjs
---

IE Motion Analysis System 已生成 Windows x64 SEA 发布包 v1.0.2；可执行文件自检版本为 `IE-Platform 1.0.2 (node v24.11.1, sea)`，ZIP SHA-256 为 `19A5852B7DA50BC8FBE0A7BC0A982DFF731ECCFCF0E38A479769EFFB2D4E4E46`。

判定：发布包不含真实 `.env`，但未代码签名；目标机部署、IIS/ARR、HTTPS 与服务权限仍需组织签名和现场验收。

来源指针：`app/api/scripts/package-sea.mjs`、`app/api/packaging/部署与使用说明.md`、`handoff/03-开发记录.md`。

【待人工审核：确认后改为 status: confirmed】
