---
tags: ["综合看板", "工艺类型", "产品类型", "CMC"]
status: draft
date: 2026-12-11
source: app/api/src/modules/dashboard/dashboard.service.ts
---

综合看板工艺类型来自产线主数据；产品类型来自工位关联项目号在 CMC `cbco_records` 中的最新 `typ_of_roof`，不再使用产线表的“待补充”占位值。

判定：单一产品显示具体产品组，多产品显示“多产品”，无项目或 CMC 不可达显示“未配置”；未新增表或迁移。

来源指针：`app/api/src/modules/dashboard/dashboard.service.ts`、`app/api/src/modules/cmc/cmc.controller.ts`、`handoff/03-开发记录.md`。

【待人工审核：确认后改为 status: confirmed】
