---
tags: ["导出", "工位编码", "station_id"]
status: draft
date: 2026-12-09
source: app/api/src/modules/elements/elements.service.ts; app/api/src/modules/batch-export/batch-export.service.ts; app/api/src/modules/batch-export/workbook.ts
---

一句话结论：用户可见导出中的“工位编码”应取 `station_code`（任务导出优先用 `station_code_snapshot`）；`station_id` 仅用于内部关联。

判定：把 `station_id` 写入编码列会暴露内部主键并误导现场识别；批量工作簿和单工位 CSV 已统一使用业务编码。权威实现入口见来源文件。

【待人工审核：确认后改为 status: confirmed】
