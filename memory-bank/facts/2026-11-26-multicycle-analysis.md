---
tags: ["多循环", "分解工作台", "CT", "样本统计"]
status: draft
date: 2026-11-26
source: app/api/src/modules/elements/cycle-metrics.ts
---

# 多循环分析的 CT 与样本口径

结论：多循环分析仅以显式纳入统计的循环计算均值 CT 与样本 CV；异常循环可保留但排除统计，站点标准 CT 不把多个循环的工时总和当成单循环节拍。

为什么：同视频录入多个作业循环时，避免将例如两个 90 秒循环误计为 180 秒节拍，并保留异常观察供追溯。

判定：循环观察、模板及样本门槛实现见 [cycle-metrics.ts](../../app/api/src/modules/elements/cycle-metrics.ts)、[elements.service.ts](../../app/api/src/modules/elements/elements.service.ts) 与 [工作台帮助](../../app/web/src/pages/HelpPage.tsx)。

【待人工审核：确认后改为 status: confirmed】
