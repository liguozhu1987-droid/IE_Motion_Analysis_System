---
tags: ["BOL导出", "ExcelJS", "线平衡图表"]
status: draft
date: 2026-12-09
source: app/api/src/modules/batch-export/bol-template-workbook.ts; app/api/test/bol-current-export.cjs
---

一句话结论：ExcelJS 读写公司 BOL 模板会丢弃嵌入图表部件，导出需保留模板的 chart/drawing/media OOXML 并要求 Excel 打开时重算公式。

判定：原模板包含 Assembly LB 人员与工位图表；导出契约验证图表部件、锚点和关系在写入后仍存在。

【待人工审核：确认后改为 status: confirmed】
