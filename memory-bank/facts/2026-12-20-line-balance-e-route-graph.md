---
tags: ["Line Balance", "AI Harness", "工艺路线", "优先图", "迁移"]
status: draft
date: 2026-12-20
source: "app/api/src/modules/line-balance-planning/plan-constraints.ts; app/api/src/modules/line-balance-planning/route-graph-derive.ts; app/api/src/modules/line-balance-planning/line-balance-route-graph.service.ts; app/api/src/modules/line-balance-planning/line-balance-route-graph.controller.ts; app/api/src/modules/line-balance-planning/line-balance-planning.service.ts; deploy/sql/manual/2026-12-20-line-balance-route-graph.sql; app/api/scripts/migrate.ts; app/api/src/entities/line-balance-route-node.entity.ts; scripts/ops/check-line-balance-route-graph-migration.cjs; app/api/test/line-balance-route-graph.cjs"
---

结论：`validateRouteOrder()` 存在显式前置边（`RouteGraph.edges`）时按边判定工序先后并跳过阶段序；边成环报 `route-edge-cycle`、边被违反报 `route-edge-order`；无显式边或边端点不在节点表内时回落原 `route-stage-order` 阶段序规则，既有方案行为不变。
结论：作业挂接路线节点优先取 `ConstraintItem.route_node_id`，缺省按 `source_element_id` 匹配节点；节点 `anchor=true` 与纯设备工位、规则锚点同属「不可移出来源工位」。
结论：规则键 `line_balance_route` 的 `window`（来源动作 → 允许工位）与 `route_nodes` / `route_edges` 由 `normalizeRouteRule()` 防御性解析并落入 `RouteRuleConfig.window` / `RouteRuleConfig.graph`；规则缺省回落 `{}` 与空图，`DEFAULT_ROUTE_RULE` 同步补齐。服务端 `routeRule()`（`getActive` 失败即回落默认）已把两者注入 AI 提案校验上下文。
结论：白名单已于 2026-12-20 经用户书面同意由 47 张扩为 50 张（新增 `t_line_balance_route_node` / `t_line_balance_route_edge` / `t_line_balance_station_capacity`），并登记 `t_line_balance_plan_item.route_node_id` 与 `uq_line_balance_plan_version`；`db-scope-check.cjs` 的 `ALLOWED_TABLES` 同步。
结论：迁移三处严格对齐且由脚本校验：`deploy/sql/manual/2026-12-20-line-balance-route-graph.sql`（UP/DOWN、幂等、可回滚）、`app/api/scripts/migrate.ts`（DDL + `route_node_id` 升级 + 4 索引）、`app/api/src/entities/line-balance-*.entity.ts`（列类型/空值/主键/默认值/索引名一致）；`ops:line-balance-route-graph-check` 解析三者逐列比对，不一致即退出 1。
结论：`t_line_balance_plan_item.route_node_id` 在实体中不加外键关系：优先图按任务维护、需可重导入，且 `migrate.ts` 与手工 SQL 均未建 FK，加 `@ManyToOne` 会让 dev 的 `synchronize` 造出生产没有的约束，形成结构漂移。
结论：优先图数据入口已落地（F 批）：`line-balance-route-graph.service.ts::loadGraph()` 按 `tenant_id + task_id` 读 `t_line_balance_route_node/edge`，`applyToRule()` 实现库图覆盖规则 JSON、无库图原样返回规则；`plan-constraints.ts` 增「阶段节点按来源阶段匹配」（节点无 `source_element_id` 时按 `stage_no` 匹配，手工作业仍豁免）。详见 `app/api/src/modules/line-balance-planning/line-balance-route-graph.service.ts`、`route-graph-derive.ts`。
结论：反推口径（`route-graph-derive.ts::deriveRouteGraph()`）：同一 `t_task_station.seq_no` 合并为一个阶段节点、相邻阶段生成 `hard` 边、同阶段不建顺序边；节点/边 ID 由 `task_id + 阶段` 确定性派生，`derive` 的 `merge` 只补缺口、`replace` 清空重建。
结论：最小维护接口仅覆盖节点/边增删改：`GET/POST /tasks/:taskId/line-balance-route-graph`、`POST .../derive`、`POST|PATCH|DELETE .../nodes[/:nodeId]`、`POST|DELETE .../edges[/:edgeId]`；不提供画布 UI。加边拒绝自环/重边/成环，删节点级联删边，足以表达「调整阶段归属、断边、加边」。见 `line-balance-route-graph.controller.ts`。
结论：图窗口仍取规则 JSON `line_balance_route.window`——`t_line_balance_route_node/edge` 无窗口列，落库窗口需另立 DDL。
结论：生产 `synchronize=false`，部署顺序必须是先 `migrate:prod`（或执行该手工 SQL）再上新版本；否则 `t_line_balance_plan_item` 查询会因缺 `route_node_id` 列失败。
验证：`ops:line-balance-route-graph-check`（三表 10/10/10、7/7/7、12/12/12 列一致，索引 4 个一致）、`npm --prefix app/api run build` 0 错误、`ops:db-scope-check` 270 文件/50 表、8 个线平衡测试（constraints/proposal/planning/diff/feasible/ai-proposal/route-graph/task-line-balance）全 PASS。
遗留：BOP 导入未确认；存量 `route_node_id` 回填未做；迁移脚本未执行（本机无 SQL Server 实例/LocalDB/sqlcmd/docker，无测试库凭据，未连生产）。

【待人工审核：确认后改为 status: confirmed】
