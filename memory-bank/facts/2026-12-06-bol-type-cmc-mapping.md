---
tags: ["bol-export", "cmc", "project-type"]
status: draft
date: 2026-12-06
source: app/api/src/modules/batch-export/bol-current-export.service.ts
---

## 结论
公司 BOL 汇总表的 Overview Type 字段映射至 `CMC.dbo.cbco_records.topline_status`。

## 判定
该映射按用户明确要求实施；Status 仍映射至 `program_phase`。

## 来源
实现位置：[bol-current-export.service.ts](../../app/api/src/modules/batch-export/bol-current-export.service.ts)。

【待人工审核：确认后改为 status: confirmed】
