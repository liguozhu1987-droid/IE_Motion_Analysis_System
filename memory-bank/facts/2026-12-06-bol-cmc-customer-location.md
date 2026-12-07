---
tags: ["bol-export", "cmc", "customer-location"]
status: draft
date: 2026-12-06
source: app/api/src/modules/batch-export/bol-current-export.service.ts
---

## 结论
公司 BOL 汇总表的 Customer Location 暂映射至 `CMC.dbo.cbco_records.irs_location`。

## 判定
CMC 字段通过只读列元数据确认；该映射由用户确认。

## 来源
实现位置：[bol-current-export.service.ts](../../app/api/src/modules/batch-export/bol-current-export.service.ts)。

【待人工审核：确认后改为 status: confirmed】
