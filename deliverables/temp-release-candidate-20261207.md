# 临时发布候选变更清单（供人工审阅）

日期：2026-12-07
基线：`feature/new_login_information_amend` / `bc37534`
状态：候选清单，不是已批准发布包。当前 HEAD 为 `e94c32b`；未打 tag、未生成 SEA 包、未部署。

## 已确认的发布范围

- 纳入：除视频 AI 自动分解外的本轮功能，包括工作台/周期作业与分析、AI 浪费识别、AI 改善建议/分析集、结构化反馈、T126 共享规则缓存修复。
- 排除：本轮对视频 AI 自动分解页面的变更。`app/web/src/pages/AiSegmentPage.tsx` 相对 `bc37534` 的全部差异必须从发布提交和构建中排除；差异涉及循环默认数 15→3、最低值 15→3 及相应提示文字。不要直接使用当前 `app/web/dist`，它由含该排除差异的工作树构建。
- 依赖风险处置：用户选择先解决 API 生产依赖 High 风险，不接受风险豁免。
- 签名：用户确认发布包无需代码签名。

## 建议纳入人工审阅的源码变更

### API、规则与数据库脚本

```text
app/api/package.json
app/api/package-lock.json
app/api/scripts/db-scope-check.cjs
app/api/scripts/migrate.ts
app/api/scripts/seed.ts
app/api/src/app.module.ts
app/api/src/core/database/database.module.ts
app/api/src/core/rules/rules.controller.ts
app/api/src/core/rules/rules.service.ts
app/api/src/entities/element.entity.ts
app/api/src/modules/ai-suggest/ai-suggest.controller.ts
app/api/src/modules/analysis/analysis.service.ts
app/api/src/modules/analysis/engine.ts
app/api/src/modules/batch-export/batch-export.service.ts
app/api/src/modules/batch-export/bol-current-export.service.ts
app/api/src/modules/batch-export/export-model.ts
app/api/src/modules/batch-export/lca-analysis-export.service.ts
app/api/src/modules/batch-export/va-analysis-export.service.ts
app/api/src/modules/batch-export/workbook.ts
app/api/src/modules/decomposition-tasks/tasks.service.ts
app/api/src/modules/elements/cycle-metrics.ts
app/api/src/modules/elements/cycle-template-actions.ts
app/api/src/modules/elements/dto.ts
app/api/src/modules/elements/elements.service.ts
app/api/src/modules/elements/validation.ts
app/api/src/modules/stations/stations.service.ts
app/api/src/modules/suggestions/suggestions.service.ts
app/api/src/modules/system-feedback/agent-export.ts
app/api/src/modules/system-feedback/dto.ts
app/api/src/modules/system-feedback/system-feedback.controller.ts
app/api/src/modules/system-feedback/system-feedback.entity.ts
app/api/src/modules/system-feedback/system-feedback.module.ts
app/api/src/modules/system-feedback/system-feedback.service.ts
app/config/rules/cycle_sample_policy.json
```

### Web 页面与交互

```text
app/web/package.json
app/web/src/App.tsx
app/web/src/api.ts
app/web/src/components/AiWasteAnalysisSetPanel.tsx
app/web/src/components/Breadcrumb.tsx
app/web/src/pages/AiWastePage.tsx
app/web/src/pages/AnalysisPage.tsx
app/web/src/pages/FeedbackPage.tsx
app/web/src/pages/HelpPage.tsx
app/web/src/pages/SettingsPage.tsx
app/web/src/pages/TaskDetailPage.tsx
app/web/src/pages/WorkbenchPage.tsx
app/web/src/styles/ai.css
app/web/src/styles/base.css
app/web/src/styles/tasks.css
app/web/src/styles/workbench.css
app/web/src/workbench-csv.ts
app/web/src/workbench-cycle-metrics.ts
```

### 契约测试与验证脚本

```text
app/api/test/batch-export-contract.cjs
app/api/test/bol-current-export.cjs
app/api/test/cycle-metrics.cjs
app/api/test/improvement-cases-contract.cjs
app/api/test/rules-cache-coherence.cjs
app/api/test/smoke.ts
app/api/test/system-feedback-contract.cjs
app/web/test/workbench-csv.test.cjs
app/web/test/workbench-cycle-metrics.test.cjs
```

### 项目规则、决策与验证记录（源代码提交可保留；不进入运行时包）

```text
CLAUDE.md
deliverables/PST-dependency-audit.json
deliverables/PST-npm-audit-api.json
deliverables/PST-npm-audit-web.json
deliverables/gates/gate-report-20261207-205307.json
deliverables/gates/gate-report-20261207-205307.md
deliverables/gates/gate-report-20261207-211156.json
deliverables/gates/gate-report-20261207-211156.md
deliverables/gates/gate-report-20261207-220102.json
deliverables/gates/gate-report-20261207-220102.md
deliverables/gates/gate-report-20261207-220618.json
deliverables/gates/gate-report-20261207-220618.md
deliverables/gates/gate-report-20261207-221250.json
deliverables/gates/gate-report-20261207-221250.md
handoff/02-任务看板.md
handoff/03-开发记录.md
handoff/04-规则与纪律.md
handoff/明细/project_memory/business_rules.md
memory-bank/decisions/2026-12-07-cycle-action-coverage-correction.md
memory-bank/decisions/2026-12-07-cycle-outlier-and-template-coverage.md
memory-bank/decisions/2026-12-07-cycle-sample-threshold.md
memory-bank/decisions/2026-12-07-single-piece-multi-cycle-analysis.md
memory-bank/decisions/2026-12-07-system-feedback.md
memory-bank/decisions/2026-12-07-rule-cache-coherence.md
memory-bank/facts/2026-12-07-cycle-action-coverage-correction.md
memory-bank/facts/2026-12-07-cycle-outlier-and-template-coverage.md
memory-bank/facts/2026-12-07-cycle-sample-threshold.md
memory-bank/facts/2026-12-07-periodic-work-standard-time.md
memory-bank/facts/2026-12-07-rule-cache-coherence.md
memory-bank/handoffs/2026-11-22-handoff-smoke-baseline.md
memory-bank/handoffs/2026-11-25-handoff-workbench-deploy.md
deliverables/temp-release-candidate-20261207.md
```

## 发布阻塞与人工动作

1. 2026-12-08 复核依赖审计：API 完整依赖树为 6 High / 17 Moderate / 3 Low；`npm audit --omit=dev` 为 0 High / 13 Moderate / 0 Low。完整树中的 High 包括 `tar@7.5.24`（node-gyp 构建链）、`@nestjs/cli`、`glob`、`picomatch`、`tmp`。`tar@7.5.24` 仍是当前 `tar@7` 最新版；既往在 node-gyp 子树覆盖 `tar 8.0.3` 后源码构建报 `TypeError: extract needs input or file`，已撤销。此前将其归为“生产依赖 High”不准确：omit-dev 审计当前无 High；但完整依赖审计仍未通过，且用户明确拒绝 High 风险豁免，故发布仍 No-Go。未改依赖或放宽门禁；NestJS 主版本升级未获授权，需评估安全且兼容的完整树修复路径。
2. 当前 `app/web/src/pages/AiSegmentPage.tsx` 的两个变更块都必须排除；应由人工审阅后的发布提交保持基线内容。不要通过重置整个工作树或覆盖用户更改来实现排除。
3. 发布包无需代码签名；未签名本身不构成阻塞。
4. 版本追溯门禁仍待 tag。按用户明确授权，当前变更已提交为 `e94c32b`；尚未打 tag，候选范围仍需人工审阅。
5. 不要在本机当前连接的生产配置上运行写操作。当前未发现本次发布准备需要新增数据库迁移；既有迁移状态依看板/开发记录，部署前仍需重跑 `npm run ops:db-scope-check`。
6. 409 部署后需复测 `GET /api/lines/summary` 与 `GET /api/dashboard/summary`；根因是 PA10 属于两个活动任务，按当前 API 的默认最新任务选择逻辑验证，不删除或改写任务关系。

## 当前验证基线

- API/Web build：通过。
- `npm run test:gate -- --profile fast`：阻断门 13/13 通过；AI 分解真值评测因缺少真值而 SKIPPED；版本追溯为 advisory 失败。
- 改善闭环隔离 SQLite 契约：在 5 秒 busy timeout 后 33/0 连跑三次；正式开发库与 storage 指纹未变化。
- `npm run ops:db-scope-check`：通过，234 个文件 / 42 张白名单表，CMC 只读。
- API/Web build 与 Fast 阻断门通过不代表依赖安全门禁通过；当前未生成或部署候选包，且无需签名。
