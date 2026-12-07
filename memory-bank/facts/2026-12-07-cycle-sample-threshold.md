---
tags: ["cycle-sample-policy", "workbench"]
status: draft
date: 2026-12-07
source: app/config/rules/cycle_sample_policy.json
---

结论：循环样本规则最低门槛为 3 个有效循环；CV 仍展示但不再提高门槛，少于 3 个可由任务负责人或管理员填写原因覆盖。规则正文与实现见 `app/config/rules/cycle_sample_policy.json`、`app/api/src/modules/elements/elements.service.ts`。

【待人工审核：确认后改为 status: confirmed】
