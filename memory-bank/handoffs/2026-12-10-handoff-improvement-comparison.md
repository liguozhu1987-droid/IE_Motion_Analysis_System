---
tags: ["改善对比", "人工要素映射", "Case复测", "单页报告"]
status: done
date: 2026-12-10
source-agent: Copilot SDK
target-agent: 下一位接手 Agent
---

# 改善对比人工归因与复测验证续作

## 项目目标

完成改善对比的人工要素配对/措施归因、Case 复测版本关联与验证回写；交付单页报告，并在授权真实任务中验收。

## ✅ 已完成 & 已确认事实

- 单页报告已完成：A4 横向单页，16 工位 Puppeteer 回归通过；390px 视口无页面横向溢出，宽表仅在表格容器内滚动。
- 用户明确批准仅在本地扩展现有白名单表 `t_improvement_case` 的 schema；该同意不包含生产迁移、写入或部署。
- 已起草 Case 后版号、映射 JSON、确认人/时间字段及幂等迁移；新增归因保存/对比验证 API、产线措施数据扩展和人工映射表单。以上代码尚未完成验证。
- 工位净 ΔCT 仍是权威口径；映射后标准工时只回填单条 Case 的 `after_ct`，不得改写 `actual_save_s` 或在多个 Case 间分摊工位净变化。
- CSS 类名门禁与 API/Web typecheck 均已通过；单页测试通过。
- API/Web build、隔离 Case 契约 37/0、390px 归因编辑器和打印隐藏回归、DB scope check 均已通过。

## ⏸️ 当前卡点、缺失数据、风险

- 本机实现与专项验证已完成；仍需真实任务验收。
- 浏览器附件明确显示没有共享页面（虽然用户有页面打开但未共享），无法验证真实业务账号/真实任务。
- 未连接或写入生产数据库，未执行迁移、部署或提交。

## 📌 下一步优先动作

1. 用户在授权登录页面中验证真实任务的后版选择、人工映射、Case 验证回写与图表；勿发送密码。
2. 若真实任务暴露字段/数据质量问题，再按实际数据修正并补回归。
3. 生产迁移、部署或数据库写入须另行获得书面授权。

## ❓ 待人工确认口径

- schema 本地扩展已获用户确认；生产迁移/写入/部署仍需另行授权。
- 真实任务验收入口仍待用户提供已授权登录的共享页面或任务入口。

## 📎 关联记忆文件

- [改善对比策划文档](../../deliverables/改善对比模块现状评估与功能策划-20261210.md)
- [任务看板](../../handoff/02-任务看板.md)（T201）
- [开发记录](../../handoff/03-开发记录.md)
- [Case 实体](../../app/api/src/entities/improvement-case.entity.ts)
- [Case 服务](../../app/api/src/modules/improvement-cases/improvement-cases.service.ts)
- [产线对比页面](../../app/web/src/components/LineScenarioComparison.tsx)
