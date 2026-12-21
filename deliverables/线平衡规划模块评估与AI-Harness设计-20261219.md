# 线平衡规划模块评估 · AI 辅助规划 Harness 与方案版本管理设计

> 任务：T251（线平衡规划模块代码评审与行业最佳实践对标）
> 日期：2026-12-19　范围：只读分析，未修改业务代码、未连接/写入数据库、未部署
> 结论依据：本仓库代码位置逐条标注；行业实践附可核实来源
> 交付物性质：评估 + 方案设计（不包含实施授权）

---

## 0. 结论摘要

1. **现状定位**：本系统的线平衡规划是「任务锁定版本内的**手工再分配 + 即时重算**」工具，不是求解器。数据模型（计划作业 + OP 角色 + 派生依赖）足够支撑"人工排布—即时校验—送审发布"闭环，但**没有任何"工艺路线"一等实体**：工序先后关系完全由 `station_order` / `op_order` 两个行序号**派生**，因此把一条作业从工位移到另一工位、把顺序号改小，系统不会判定"违反工艺路线"。
2. **关键缺口（按严重度）**：
   - **P0 无工艺路线硬约束**：跨工位无先后边（仅同一 OP 跨站才有边），移动作业不会被拦截 → 与本项目"先保证工艺路线正确"的立场直接冲突。
   - **P0 时间可自由改写**：`standard_time_s` 仅校验 `≥0`，不校验与来源 `std_time` 的守恒关系，"取消/合并"可以凭空缩短工时而不被发现。
   - **P0 节拍不设门禁**：`takt_load_pct > 100%` 只显示为红色，**不阻塞送审发布**（`assertPublishable` 只查 `issues`/指纹/瓶颈>0）。
   - **P1 缺平滑指数（SX）与工位数决策**：只有平衡率、瓶颈/Takt 负荷；工位数固定等于任务工位数，无法表达"合并/拆分产线"（ECRS 的 C）对工位数的影响。
   - **P1 作业分配表 CT 与平衡图 CT 口径不一致**：表格按 Code 累加 Work/Walk/Wait，平衡图按并行阶段取 max，存在并行组时两处数字不同（与设计稿 §14 宣称的"同源"不符）。
   - **P1 版本治理不完整**：有 `version_no`/`parent_plan_id`/状态机，但无版本对比、无评分、无变更审计（仅"删除动作要素"写审计），版号用 `count(*)+1` 生成存在并发竞争。
3. **行业对标**：Teamcenter（BOP + 线平衡图 + Takt 超载可视化 + 拖拽分配 + 人机区分 + 方案替代比较）、Tecnomatix Process Designer（前置关系 + 未分配作业池 + 站内重排序）、DELMIA Process Planning（工艺计划 + 工时研究 + 资源间负荷均衡）、Proplanner（多层工艺 + 前置图 + 按 Takt 自动平衡 + 场景）、Timer Pro（按人数/产量/节拍平衡 + 拖拽）共同的做法是：**工序优先图是一等公民，平衡是在优先图约束下的分配问题**。本系统恰好缺这一层。
4. **AI 辅助的正确形态**：LLM **不做排程求解、不产出工时数字**，只产出**受白名单约束的编辑意图（Edit DSL）**；由服务端确定性编译 + 复用现有 `analyzeLineBalancePlan` 重算 + 分层校验器判定 → 不合格即回退基线。该模式与本仓库已有的 `ai-suggest/validator.ts`（三轮确定性校验 + 处置留痕 + "数字由服务端算"）完全同构，可直接复用范式。
5. **版本管理**：在现有"草稿→送审→发布（旧版 superseded）"之上补三件事即可达到行业基线：**不可变发布快照 + 任意两版本结构化 diff/评分对比 + 全量变更审计**；回滚采用"从历史版本 clone 新版本再发布"（append-only），不原地改写历史。
6. **Skill 现状**：本机项目技能只有 `motion-analysis-improvement`（动素/ECRS/Excel）与 `memory-bank`，全局 `~/.claude/skills` 36 个目录与本会话可用技能清单中**均无制造业线平衡/产线设计技能**；差距集中在工艺优先图与 SALBP 建模、约束规则库、指标口径、PLM/工时标准接口与方案治理工作流。

---

## 1. 现状：规划逻辑、数据模型与约束能力

### 1.1 模块分布

| 层 | 文件 | 职责 |
|---|---|---|
| 实体 | [line-balance-plan.entity.ts](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/entities/line-balance-plan.entity.ts) | 方案头：状态、版号、父版本、来源指纹、takt |
| 实体 | [line-balance-plan-op.entity.ts](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/entities/line-balance-plan-op.entity.ts) | OP 角色（规划用人员编号，非员工账号） |
| 实体 | [line-balance-plan-item.entity.ts](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/entities/line-balance-plan-item.entity.ts) | 计划作业：工位、OP、时间类别、标准时间、顺序、并行组、等待/走动 |
| 实体 | [line-balance-plan-dependency.entity.ts](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/entities/line-balance-plan-dependency.entity.ts) | 作业前后关系（**派生**，非人工编辑） |
| 计算 | [planning-engine.ts](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/line-balance-planning/planning-engine.ts) | 纯函数：派生长依赖、拓扑时间轴、工位 CT、瓶颈、平衡率、16 类校验问题 |
| 来源 | [plan-source-activities.ts](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/line-balance-planning/plan-source-activities.ts)、[planning-source-elements.ts](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/line-balance-planning/planning-source-elements.ts) | 从锁定版本动作派生 Work/Machine/Walk/Wait 计划项与作业段过滤 |
| 服务 | [line-balance-planning.service.ts](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/line-balance-planning/line-balance-planning.service.ts) | 创建/预览/保存/复制/送审/发布/退回/删除/来源指纹 |
| 接口 | [line-balance-planning.controller.ts](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/line-balance-planning/line-balance-planning.controller.ts)、[line-balance-planning.dto.ts](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/line-balance-planning/line-balance-planning.dto.ts) | 11 个端点；DTO 白名单字段 |
| 前端 | [LineBalancePlanPage.tsx](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/web/src/pages/LineBalancePlanPage.tsx)、[LineBalancePlanCharts.tsx](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/web/src/components/LineBalancePlanCharts.tsx)、[line-balance-plan-utils.ts](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/web/src/line-balance-plan-utils.ts) | 作业分配表（WCT）、SOS 矩阵、人员/工位平衡图、校验摘要 |
| AI | [line-balance-suggestions.ts](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/ai-insight/line-balance-suggestions.ts) | 现有"AI 线平衡建议"=文本建议 + 引用校验，**不产出可执行方案** |

### 1.2 规划逻辑（真实流程）

1. **建方案**：`create()` 读任务锁定工位与要素快照 → [seedSourcePlan()](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/line-balance-planning/line-balance-planning.service.ts#L112-L172) 按工位顺序逐个要素生成计划项；**每个非纯设备工位自动生成一个 OP**（`OP01…OPnn`），`station_order` 与 `op_order` 均按要素顺序自增，同要素派生的"人员 + 设备"两项共用一个 `parallel_group`。
2. **调方案**：前端改工位/OP/站内顺序/OP 顺序/并行组/等待方式/走动起终点/工时/频次 → 防抖调 `preview` 即时重算（[page](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/web/src/pages/LineBalancePlanPage.tsx#L924-L970)）。
3. **存方案**：`save()` 全量替换 OP/作业/依赖，写删除审计（[service#L501-L586](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/line-balance-planning/line-balance-planning.service.ts#L501-L586)）。
4. **送审/发布**：`submit()` → 负责人 `publish()`，发布时把同任务旧发布置 `superseded`（`SERIALIZABLE`），并有唯一索引兜底（[migrate.ts#L1185](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/scripts/migrate.ts#L1185)）。
5. **来源漂移**：任务快照指纹 `source_fingerprint`（[service#L931-L998](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/line-balance-planning/line-balance-planning.service.ts#L931-L998)）不匹配则禁止送审/发布，只能"复制新版本"。

### 1.3 约束能力清单（代码可验证）

| 约束 | 实现位置 | 拦截时机 | 说明 |
|---|---|---|---|
| OP 编号格式/唯一 | [service#L426-L434](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/line-balance-planning/line-balance-planning.service.ts#L426-L434) | 保存 | `OP01…OP999` |
| 纯设备工位只允许 Machine、不得分配 OP/看守 | service#L438-L444 | 保存 + 引擎 issue | 与"首期每工位单设备"口径绑定 |
| 工位必须属于任务、OP 必须在方案内 | service#L436-L454 | 保存 | 防跨任务引用 |
| 来源要素/作业段必须属于锁定版本 | service#L455-L461 | 保存 | 只校验"是否属于"，**不校验工时归属守恒** |
| 作业 ID 唯一/属于本方案 | service#L462-L464、L492-L494 | 保存 | |
| 标准时间 `>0` | 引擎 `invalid-time`（[planning-engine.ts#L136-L140](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/line-balance-planning/planning-engine.ts#L136-L140)） | 送审门禁 | DTO 允许 `0` |
| 时间类别必填 | 引擎 `unclassified`（#L141-L143） | 送审门禁 | |
| 等待方式必填、走动起终点必填 | 引擎 #L144-L149 | 送审门禁 | 走动**无距离/时长联动** |
| 工位/OP 同序并行语义 | 引擎 #L170-L199 | 送审门禁 | 并行组必须显式且唯一；同 OP 不得并行人员作业；同工位不得并行多设备 |
| 依赖无环 | 引擎 #L201-L242；service `findDependencyCycle` #L1088-L1107 | 保存 + 送审 | 环来自行序号，理论上可自造 |
| 至少一个 OP / 至少一项作业 / takt 已确认 | service `withEmptyPlanIssue` #L1109-L1122 | 送审门禁 | `missing-takt` 仅当 takt 为空 |
| 来源未漂移 | service `assertPublishable` #L1124-L1130 | 送审/发布 | |
| **节拍可达性** | 仅 `takt_load_pct` 展示（引擎 #L330） | **不拦截** | >100% 仍可发布 |
| **工艺路线先后** | 无 | 无 | 见 1.4 |
| **工位数增减** | 无（工位来自任务快照） | — | 前端只能"添加 OP"（page#L952-L958） |

### 1.4 关键事实：工序关系是"派生"而非"约束"

[buildPlanningDependencies()](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/line-balance-planning/planning-engine.ts#L92-L120) 的规则是：

- 同一 `station_id` 内：按 `station_order` 严格递增建边；
- 同一 `op_code` 内：按 `op_order` 严格递增建边（**可跨工位**）；
- 其它情况：无边。

推论（这是本系统与工业线平衡软件最本质的差距）：

1. 一条作业从工位 A 移到工位 B，只要改 `station_id` 与顺序号，**不会产生任何违规**——原来的"A 在 B 之前"这条工艺关系随行序号一起消失。
2. 除非该作业与另一作业由**同一个 OP 顺序**串联，否则跨工位先后约束不存在；典型的"焊接→涂胶→装配"这种跨工位强顺序在模型里无法表达。
3. 依赖表每次保存先 `delete` 再 `insert`（service#L507-L521），是**缓存/派生结果**，不是可审计的工艺约束资产。
4. `source_seq`（来源动作全局序号）被保存下来但**不参与任何校验**，仅用于展示/追溯。

### 1.5 指标口径现状

| 指标 | 公式（代码） | 位置 |
|---|---|---|
| 工位 CT | 按 `station_order` 分阶段：非纯设备站取 `max(各 OP 本阶段工时之和, 本阶段非机器工时最大值)` 累加；纯设备站取本阶段机器最大值 | [planning-engine.ts#L244-L283](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/line-balance-planning/planning-engine.ts#L244-L283) |
| OP 负荷 | Work + Walk + `must_attend` Wait（+ 需看守的 Machine） | #L77-L85、#L285-L306 |
| 全线瓶颈 | `max(各工位 CT, 各 OP 负荷)` | #L308-L314 |
| 工位/人员平衡率 | `Σ(工位CT)/(工位数×瓶颈)`、`Σ(OP负荷)/(OP数×瓶颈)` | #L318-L323 |
| Takt 负荷 | `瓶颈 / takt × 100%`（仅展示） | #L330 |
| **平滑指数 SX** | **缺失** | — |
| 平衡损失 | 图表以"补偿"柱表达 | [LineBalancePlanCharts.tsx#L270-L290](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/web/src/components/LineBalancePlanCharts.tsx#L270-L290) |

**口径冲突（P1，建议修正）**：作业分配表的"工位 CT"列取 [planCumulativeCtByItemKey()](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/web/src/line-balance-plan-utils.ts#L196-L224)（按 `station_code` 把 Work/Walk/Wait **逐行累加**，Machine 不计），页面在 [line 721 与 1068](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/web/src/pages/LineBalancePlanPage.tsx#L1068-L1068) 使用；而平衡图/送审门禁用引擎 `station_rows[].ct_s`（并行阶段取 max）。**只要存在并行组，两处 CT 必然不同**；这与 `handoff/明细/project_management/2026-12-09-line-balance-planning.md` §14"与 `station_rows[].ct_s` 同源"的描述不一致，属于实现漂移。

---

## 2. 对标行业实践与本系统可借鉴项

### 2.1 对标表

| 能力 | 本系统 | 行业实践 | 差距结论 |
|---|---|---|---|
| 工艺结构 | 无 BOP/工艺路线实体；顺序=行序号 | Teamcenter 在 BOP 中创建工序与操作顺序（Process/Operation 层级），线平衡在 BOP 之上分配；Tecnomatix Process Designer 以"作业 + 前置关系"建模后分配到工位；Proplanner 支持多层工艺（routings）与前置图 | **必须补"工艺优先图"这一层** |
| 平衡视图 | 人员图 + 工位图 + SOS 矩阵 + Takt 参考线（已较完整） | Teamcenter：交互式线平衡图，超 Takt 工位高亮，拖拽在工位间分配操作；Tecnomatix：多资源视图、未分配作业视图、站内拖拽重排；Timer Pro：按人数/产量/节拍平衡并拖拽 | 视图已接近；**缺"未分配作业池"与"站内顺序拖拽"**（现为数字输入） |
| 自动平衡 | 无（明确"不提供自动优化求解"） | Proplanner：按 Takt 的 Auto Balance + 随机种子（可复现）；学术侧：RPWM/Kilbridge-Wester 等启发式，SALBP-1/2/E | 建议以**确定性启发式**（RPWM）作为"可行解基线"，而非直接上 LLM 求解 |
| 人机区分 | Work/Machine/Walk/Wait 四类，Machine 不计入人员负荷与工位 CT | Teamcenter 平衡中区分机器与人工，支持操作员部分产能、操作员间协作/依赖 | 方向一致；**缺"操作员部分产能/多人协作"与多设备** |
| 方案对比 | 只有"复制方案"与状态机，无 diff/评分 | Teamcenter 支持同一产线的替代方案（alternatives）并评估；DELMIA 以虚拟验证方式比较替代工艺计划 | **需补方案 diff + 评分对比** |
| 工时标准 | 复用 `std_time`、周期作业归一、Machine 区间 | Teamcenter 集成 MTM/TiCON 时间标准；Timer Pro/Proplanner 支持秒表与预定时间 | 已有基础；**缺"工时守恒"约束**（见 2.3） |
| 资源/布局 | 首期每工位单设备；走动有起终点无距离/时长 | Line Designer/Plant Simulation 把工位空间、物流路径纳入；DELMIA 用 3D 工厂做干涉与路径校验 | 属后续阶段；当前至少可补"走动时长与距离字段" |
| 变更治理 | 状态机 + supersede + 来源指纹；审计仅覆盖删除要素 | Teamcenter：baseline 是不可变命名快照，配合变更工作流与影响分析 | **需补发布快照不可变性证明 + 全量变更审计** |

> 说明（术语纠偏）：**DELMIA Apriso 是 MES/MOM（制造运营执行）产品**，其职责是实时管控生产、质量、人工与设备，不承担线平衡/工艺计划编排；Dassault 体系内做工艺计划与负荷均衡的是 **DELMIA Process Planning / 3DEXPERIENCE Process Engineering**。做对标时应把两者分开，否则会误以为 MES 具备 ALB 能力。

### 2.2 可直接借鉴的 6 条（按优先级）

1. **把"工序优先图"提升为一等对象**，并由它派生依赖表；平衡只在优先图允许的范围内做分配（Teamcenter BOP + Tecnomatix precedence 的共同做法）。
2. **未分配作业池（unassigned bin）**：Tecnomatix 专门提供"尚未分配到工位的作业"视图，避免漏项；本系统可加"未分配 OP / 无工位"筛选与计数。
3. **Takt 作为硬门禁而非装饰**：Teamcenter 把超 Takt 的工位标为超载并要求处理；本系统应把 `takt_load_pct > 100%` 纳入送审阻断（或至少要求负责人书面豁免理由）。
4. **确定性自动平衡作为"参考基线"**：RPWM + 固定工位数（SALBP-2）产出基准方案；人工/LLM 方案必须与之对比（不劣化才允许发布）。
5. **替代方案比较**：同任务允许多个并列草案，提供指标对比表（平衡率、SX、Takt 负荷、OP 数、行走总时长、变更幅度）。
6. **工时守恒校验**：任何"合并/拆分/取消"都必须满足 `Σ子项标准时间 = 来源标准时间（±0.01s）`，杜绝凭空节省（本系统当前完全缺失）。

### 2.3 本系统相对优势（不要丢掉）

- **来源快照 + 指纹 + 审批状态机**已经比多数 Excel 线平衡工具严谨；
- **四类时间（Work/Machine/Walk/Wait）+ 并行组 + 走动起终点**的表达力，明显强于只记"作业时间"的通用平衡工具；
- **不写回 `t_element`** 的隔离原则，使"规划模拟"与"动作事实"分离，这是引入 AI 的前提条件（AI 只能在草稿层活动）。

---

## 3. 问题 2：AI 辅助线平衡的 Harness 设计

> 立场：**工艺路线正确是第一约束；只有在大工艺路线范围内才允许重排、组合、简化。**

### 3.1 设计原则（先把 LLM 放进笼子）

1. **LLM 不产出工时、不产出拓扑、不直接落库**。它只产出"编辑意图"（对既有作业的移动/重排/并行/合并/取消），所有数值由服务端从来源快照取。
   —— 这与本仓库既有规则一致：[validator.ts](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/ai-suggest/validator.ts#L1-L13) 明确"全部确定性可计算"、five_w 注释"数字仍由服务端算"。
2. **可行性由确定性校验器判定，不由模型自述**。行业与学术共识是 LLM 直接求解组合优化会产生不可行解（ConstraintBench 用 Gurobi 真值 + 确定性 verifier 校验；端到端 CO 论文需专门 RL 训练才把可行性拉到可用水平）。
3. **Fail-closed**：任何硬约束违规、解析失败、超时、熔断 → 不产生方案，界面回退到基线并展示违规原因。
4. **可复现**：记录模型、prompt 版本、温度、来源指纹、编辑意图哈希；同一输入可重放。

### 3.2 约束分层（L0–L4）

| 层 | 内容 | 谁能改 | 执行者 | 违反后果 |
|---|---|---|---|---|
| **L0 事实层** | 来源快照（工位、版本、要素、`std_time`、作业段、设备区间）、周期作业归一结果 | 只能改动作分解并重新锁定版本 | 指纹比对 | 方案过期，禁止送审/发布 |
| **L1 工艺路线层（硬）** | 工序优先图 R（节点=作业组/来源要素；边=必须先于）、关键锚点（不可移动作业：质量门、设备绑定、焊接/涂胶等）、作业段边界、跨段禁止合并 | 仅工艺/IE 负责人 | 新校验器 V2/V3 | 直接判不可行，不进入候选 |
| **L2 资源与排程层（硬）** | 每工位单设备（首期）、同 OP 不得并行、并行组语义、走动起终点必须相邻可达 | IE/工艺 | 现有引擎 issues + V5 | 不可行 |
| **L3 组织与合规层（半硬）** | 技能资质、安全、人体工学、检验点、防错要求 | 现场/质量/安全 | 人工签核清单 | 需签核才允许发布 |
| **L4 目标层（软，用于评分）** | Takt 满足、工位数、平衡率、SX、行走总时长、变更幅度（ECRS churn） | 规划者 | 评分器 | 不劣化基线才推荐 |

**L1 的落地是本题的核心**。两条路径：

#### 路径 A：免 DDL（建议先做，不触碰 CLAUDE.md 白名单）

1. **参考路线 R0**：以"基线方案"（首次生成的种子方案或当前已发布版本）作为 R0，按 `station.seq_no` → `element.seq` → `segment_no` 生成全序；对同一来源要素派生的"人员项 + 设备项"视为同一工序节点（用 `parallel_group` 归并）。
2. **锚点与可移动窗口**：写入现有 `t_rule_set` 的新规则键（如 `line_balance_route`，JSON），由 `RulesService.getActive('line_balance_route')` 读取——本系统已有该能力与调用范式（[service#L82](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/line-balance-planning/line-balance-planning.service.ts#L82) 读 `motion_standard`）。规则内容示例：
   ```json
   {
     "anchor_types": ["焊接", "涂胶", "扭矩锁付", "气密检测"],
     "immovable_element_ids": ["..."],
     "movable_window": [{"from": "ST10", "to": "ST30", "allow_reorder": true}],
     "forbid_cross_segment_merge": true
   }
   ```
3. **校验器以 R0 为基准判定"是否破坏工艺顺序"**，不新增表、不改白名单。

#### 路径 B：需书面授权（第二步）

新增 `t_line_balance_route_node`（工序节点 + 前后边 + 锚点标记）或为 `t_line_balance_plan_item` 增列 `route_node_id` / `is_anchor` / `movability`。按 `CLAUDE.md` §1.2，**新增表/改表必须用户书面同意 + 更新白名单 + `migrate.ts` 幂等 DDL + `ops:db-scope-check` 通过**；本期仅作设计，不落地。

### 3.3 编辑 DSL（LLM 的唯一输出）

```ts
// 仅允许这些操作；每个操作必须带证据引用（来源 item / 要素 id / 规则键）
type PlanEditOp =
  | { op: 'move';       itemId: string; toStationId: string; toOpCode: string; afterItemId?: string; evidence: string[] }
  | { op: 'reorder';    itemId: string; afterItemId: string; evidence: string[] }
  | { op: 'regroup';    itemId: string; withItemIds: string[]; parallel: boolean; evidence: string[] }
  | { op: 'assign_op';  itemId: string; toOpCode: string; evidence: string[] }
  | { op: 'merge';      itemIds: string[]; keepItemId: string; timeSplit: { itemId: string; seconds: number }[]; evidence: string[] }
  | { op: 'split';      itemId: string; parts: { label: string; seconds: number }[]; evidence: string[] }
  | { op: 'remove';     itemId: string; reason: string; evidence: string[] }   // 对应现有 removed_items.reason
  | { op: 'add_op';     label?: string }
  | { op: 'remove_op';  opCode: string };

interface Proposal {
  ops: PlanEditOp[];
  intent: { ecrs: 'E' | 'C' | 'R' | 'S'; summary: string; expected_effect: string };
  risk: string[];          // 必须列出需现场签核项
  rejected_alternatives?: { idea: string; why_rejected: string }[];
}
```

铁律：

- `move/reorder/regroup/assign_op/remove` 不改变任何时间；
- `merge/split` 必须 `Σ = 原 item.standard_time_s`（容差 0.01s），否则判 `time-not-conserved`；
- `split` 只能基于来源要素已测得的标准时间切分，**不允许模型填写新的总时间**；
- 任何 id 不存在/不属于本方案/不属于锁定版本 → 整条 proposal 作废（不做"部分采纳"，避免拼接出怪方案）。

### 3.4 确定性校验器（V1–V8）

在服务端新增纯函数模块（建议 `plan-constraints.ts`，与 `planning-engine.ts` 同级、同样可被测试直接 require）：

| 编号 | 校验 | 判定 | 违规代码 |
|---|---|---|---|
| V1 | 结构/引用 | item/op/station 均存在且属于本方案；来源要素属于当前锁定版本 | `ref-invalid` |
| V2 | **工艺顺序** | 若 R0 中 `a ≺ b`，则新方案中 `rank(a) < rank(b)`，或二者同工位同并行组（视为同时发生）；否则不可行 | `route-violation` |
| V3 | 锚点/窗口 | 锚点作业工位不得变化；移动必须落在声明的 movable_window 内；跨作业段不得合并 | `anchor-violation` / `window-violation` / `segment-merge-forbidden` |
| V4 | 工位能力 | Machine 类作业只能进 `machine_only` 工位；纯设备工位不得出现人员作业（复用现有 issue 语义） | `capability-violation` |
| V5 | 资源/并行 | 复用现有 `station-order-collision` / `operator-parallel-conflict` / `machine-parallel-conflict` / `dependency-cycle` | 原 issue code |
| V6 | **工时守恒** | `Σ merge/split 子项 = 来源标准时间`；`source_std_time_s` 与快照一致 | `time-not-conserved` |
| V7 | 目标 | `takt` 已确认时：候选 `line_bottleneck_s ≤ takt`（硬）；否则进 L4 评分 | `over-takt` |
| V8 | 证据 | `evidence[]` 全部命中白名单（item_id / element_id / rule_key），文案不得含未经验证的秒数 | `evidence-invalid` |

排序函数建议：对 R0 做拓扑最长路径，得到每个工序节点的 `rank`；并行节点共享 rank。判定为 `rank_new(a) < rank_new(b)`，其中 `rank_new` 由新方案的 `station seq → station_order → op_order` 计算。这样既允许"同站/并行组内互换"，又不允许"把后面的工序挪到前面"。

### 3.5 可行解生成：先用确定性启发式圈定"可行域"，再让 LLM 在域内挑

**这一步是"避免不着边际方案"的关键**：LLM 不做分配，而是**从已验证的候选池中选择 + 局部 ECRS 改编**。

1. **固定 m（工位数不变）→ SALBP-2 形式**：给定工位集合与优先图 R0，用 RPWM（Ranked Positional Weight：节点权重 = 自身工时 + 其后继工时之和）降序分配，容量上限 = 目标节拍（先以 `takt`，无 takt 则以 `ΣT/m` 的 1.05 倍试算）。
2. **生成 K=5 个候选**：RPWM、最长作业优先、最多后继优先、最小并行损失、随机种子（固定 seed，可复现）。
3. **每个候选都跑 V1–V7**，只保留可行集合 F。
4. **LLM 输入 = 问题描述 + R0 + 基线方案 + F 的指标摘要（不传全量作业明细，控制上下文）+ 规则键**；输出必须是 `Proposal`，且 `ops` 只能作用于 F 中存在的 item。
5. **若 F 为空**（例如 takt 本身就不可达）→ 不走 LLM，直接返回"当前工位数与 takt 下不可行，需要增加工位/降低 takt/ECRS 消除作业"，避免模型编造。

> 工位数可变（合并/拆分产线，对应 ECRS 的 C）应作为**显式提案**：仅生成方案、标注"需产线负责人确认工位数变更"，不自动落地。

### 3.6 运行时流程与回退

```
前置门禁（缺一不可）
  ├ 方案必须是 draft（save 已强制）
  ├ 来源指纹一致（否则只允许 clone 后生成）
  ├ 调用者具备任务编辑权（assertPlanEditor）
  └ AI 开关开启（LlmGatewayService 已支持 AI_ENABLED + 熔断）

生成循环（最多 2 次修复）
  1) candidates = deterministicFeasible(K)            // 3.5
  2) proposal  = llm.chat(prompt, responseFormat: json_schema strict, temperature≈0.2)
  3) draft     = compileOps(baseline, proposal.ops)   // 纯函数，id 全量映射，越界即整条作废
  4) analysis  = analyzeLineBalancePlan(...)          // 复用现有引擎
  5) verdict   = validate(V1..V8) + score(L4)
  6a) 全部硬约束通过 且 score ≥ baseline → 返回候选（仅返回，不落库）
  6b) 硬约束失败 → 把结构化违规列表回灌（最多 2 次）
  7) 超过重试上限 / 解析失败 / 超时 / 熔断 → 返回 baseline + 违规摘要（fail-closed）

落地
  └ 用户在界面上逐条审阅并点击"应用" → 走现有 PATCH /:planId（事务）→ 送审 → 负责人发布
```

回退策略分三档：

| 档位 | 触发 | 动作 |
|---|---|---|
| 软回退 | 仅 L4 评分变差（平衡率下降但 Takt 仍满足） | 返回候选 + 红色对比标注，默认不勾选 |
| 硬回退 | 任一 V1–V7 违规 | 丢弃候选，返回基线；界面展示违规代码与作业列表 |
| 系统回退 | LLM 超时/熔断/解析失败 | 返回基线 + "AI 不可用"提示；可手动使用确定性候选 F |

配套：机器生成内容必须可辨识——方案名加 `[AI]` 前缀或在 `review_note` 标注；审计写入 `before_json`（基线指标）与 `after_json`（候选指标 + proposal 哈希 + 模型名）；`ai_usage_event` 已具备按 feature 记用量能力（[llm-gateway.service.ts#L13-L22](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/ai/llm-gateway.service.ts#L13-L22)），需扩展 feature 枚举。

### 3.7 指标补齐（线平衡设计的基本要求）

在 `planning-engine.ts` 的 `PlanningAnalysis` 增加（纯增量，不破坏现有契约）：

```
平滑指数  SX = sqrt( Σ_i (C - CT_i)^2 )，C = max_i CT_i
平衡损失  BL = Σ_i (C - CT_i)
工位数    m（显式返回，便于"工位数不变/变更"判定）
可行性    feasible = (所有硬校验通过) && (takt == null || C <= takt)
```

其中 SX 是学术界评估"负荷均匀度"的标准辅助目标（SALBP-1/E 文献中的 smoothness index）；本系统现有平衡率只反映"平均水平"，无法区分"两站略低"与"一站极低"。

### 3.8 验收与回归

- 在现有纯函数测试（[app/api/test/line-balance-planning-engine.cjs](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/test/line-balance-planning-engine.cjs)）中新增 golden case：路线倒置、跨段合并、工时凭空增减、锚点移动、takt 不可达、并行冲突、循环依赖；
- 增加性质测试：任意通过 V1–V8 的方案，其 `timeline` 必然完整（`visited === items.length`）且 `elapsed_s ≥ max(ct_s)`；
- 门禁：`npm --prefix app/api run test:line-balance-planning`（沿用现有脚本名）+ `ops:db-scope-check`（若涉及 DDL）。

---

## 4. 问题 3：LLM 生成方案的版本管理

### 4.1 现有基础与缺口

| 能力 | 现状 | 位置 |
|---|---|---|
| 版本号 | `version_no`，按 `count(同任务方案)+1` 生成 | [service#L595-L597](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/line-balance-planning/line-balance-planning.service.ts#L595-L597) |
| 版本树 | `parent_plan_id` 单向父指针 | plan 实体 #L12 |
| 状态机 | `draft / in_review / published / superseded` | plan 实体 #L10 |
| 基线唯一性 | 每任务仅一个 `published`（部分唯一索引） | [migrate.ts#L1185](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/scripts/migrate.ts#L1185) |
| 来源追溯 | `source_fingerprint` + 漂移阻断 | service #L931-L998、#L1124-L1130 |
| 删除保护 | 仅有子版本引用时禁止删父；仅草稿可删 | service #L783-L805 |
| **版本 diff** | 无 | — |
| **方案评分** | 无 | — |
| **变更审计** | 仅"删除动作要素" | service #L522-L585 |
| **回滚** | 无显式入口（只能手工复制历史方案） | — |

隐藏问题：`nextVersion = count(*) + 1` 在并发复制时会撞号；`version_no` 是"任务内全局流水号"，不是"分支版本号"，版本树一旦分叉，编号无法表达父子层级。

### 4.2 行业最佳实践（可映射的部分）

1. **不可变快照 + 命名基线**：Teamcenter 的 baseline 是"命名的只读快照"，创建后不可改，用于里程碑交付与审计（这正好对应本系统 `published` 语义）。
2. **生命周期阶段迁移 + 可回滚**：MLflow Model Registry 的 `Staging → Production → Archived` 阶段迁移、别名/版本引用与回滚，是"方案版本"最贴近的工程范式（本系统 `draft/in_review/published/superseded` 已是同一思路）。
3. **变更工作流 + 影响分析**：Teamcenter 的变更管理强调"变更前先看影响面（哪些下游被引用）"——对应本系统的 `parent_plan_id` 子版本引用与 `source_fingerprint` 漂移。
4. **来源可复现**：AI 产出必须绑定"输入快照 + 模型 + prompt 版本"，否则无法解释"为什么这一版这么排"。

### 4.3 建议方案（本系统可直接落地）

#### 4.3.1 版本模型（不改表）

- **版本 = 不可变快照**：`draft` 可改；`in_review/published/superseded` 一律只读（现有 `save()` 已强制 `status==='draft'`）。
- **分支 = clone 链**：`parent_plan_id` 表达派生关系；`version_no` 保留为"任务内全局流水号"（保证唯一与可排序），**展示层用树结构 + 派生序号**（如 `v3`、`v3-1`、`v3-2`）由 `parent_plan_id` + `created_at` 计算，不回写数据库。
- **基线 = 唯一 published**：已有部分唯一索引保证；`publish` 时旧版自动 `superseded`，历史不删除。
- **AI 版本标记**：`plan_name` 前缀 `[AI]` + `review_note` 记录模型/prompt 版本；不建议为"AI 来源"单独加列（需 DDL 授权），先用审计记录承载。

#### 4.3.2 方案 diff（新增只读接口，无需 DDL）

`GET /tasks/:taskId/line-balance-plans/:planId/diff?baseline=:otherPlanId`

返回结构（确定性计算，规则类似现有 `compare` 模块的"前后快照"思路）：

```
{
  baseline: { plan_id, version_no, status, metrics },
  candidate: { ... },
  items: {
    added:   [...],           // 仅存在于候选
    removed: [...],           // 仅存在于基线
    moved:   [{ item_id, from: {station, op, station_order, op_order}, to: {...} }],
    retimed: [{ item_id, before_s, after_s }],
    regrouped: [{ parallel_group_before, after, item_ids }]
  },
  metrics_delta: {
    bottleneck_s, balance_rate_pp, smoothness_index, takt_load_pp,
    station_count, operator_count, walk_total_s, work_total_s, machine_total_s
  },
  route: { violations: [...], anchors_changed: [...] },
  source: { baseline_fingerprint, candidate_fingerprint, same_source: bool }
}
```

这是"基线对比"的核心：**任何一版相对基线改了什么、代价是什么**，一屏说清。

#### 4.3.3 方案评分卡（可复算，不落库也能显示）

| 维度 | 计算 | 权重建议 |
|---|---|---|
| 硬可行性 | V1–V7 全通过（布尔） | 一票否决 |
| Takt 满足 | `bottleneck ≤ takt` | 高 |
| 平衡率 | 现有 `station_balance_rate` | 高 |
| 平滑指数 | 新增 SX（越小越好） | 中 |
| OP 数量 | 越少越好（人力成本） | 中 |
| 行走总时长 | `Σ walk`（无增值） | 中 |
| 变更幅度 | 相对基线的 moved/removed 条数占比（ECRS churn） | 中（越小越易落地） |
| 证据完备 | 每条操作都有 evidence | 低 |

评分只在**送审/发布时快照一次**并写入 `t_audit_log.after_json`（现有表，无需新增）；平时按需复算（发布方案不可变，复算稳定）。

#### 4.3.4 变更审计（复用 `t_audit_log`，不新增表）

沿用现有 `entity='line_balance_plan_item' / action='line_balance_plan_item_remove'` 的写法，扩展 action 白名单：

| action | 记录内容 |
|---|---|
| `line_balance_plan_create` | 来源指纹、初始指标 |
| `line_balance_plan_save` | 变更摘要（moved/retimed/removed 计数）+ 保存前后指标 |
| `line_balance_plan_clone` | 父版本、来源指纹变化 |
| `line_balance_plan_submit` / `publish` / `reject` | 状态迁移 + 审批人 + 评分快照 |
| `line_balance_plan_ai_propose` | 模型、prompt 版本、proposal 哈希、违规列表 |
| `line_balance_plan_ai_accept` / `ai_discard` | 采纳了哪些 op、人工修改的差异 |

> 现状 `submit/publish/reject` **不写审计**，属于合规缺口，建议一并补齐（复用现有 `AuditLog` 实体，无 DDL）。

#### 4.3.5 回滚

**append-only 回滚**：选择任一历史版本 → `clone` 为新草稿（自动带最新来源快照）→ 人工确认 → 发布（旧 published 自动 superseded）。**绝不**把旧版本直接置回 published，也绝不物理删除历史。现成的 `clone()` 已实现"保留计划分配、刷新来源字段、补入新来源作业"，正是回滚所需语义。

#### 4.3.6 并发与编号

- 把 `version_no` 的生成放进事务，或改为"任务内取 max+1 加锁"；更稳妥是加唯一约束 `(tenant_id, task_id, version_no)`（DDL，需授权）。
- `publish` 已用 `SERIALIZABLE` + 部分唯一索引，保持不动。
- `clone` 与 `source_fingerprint` 校验需在同一事务内复检（当前先读后写，存在窗口）。

#### 4.3.7 界面呈现建议

- 方案选择器由"下拉 + 行内标签"升级为**版本树**（父/子层级、状态色、指标徽标）；
- 页头指标胶囊增加 `SX` 与"相对基线 Δ"；
- 新增"对比"抽屉：左基线右候选，差异按 moved/removed/retimed 分组，硬约束违规用红色块；
- "AI 提案"与"人工方案"在同一棵树里区分来源标记（AI 提案默认灰显，未采纳不进入版本历史）。

---

## 5. 问题 4：当前环境的线平衡相关 Skill 盘点

### 5.1 已核查范围与实际结果

| 范围 | 内容 | 是否有线平衡/产线设计能力 |
|---|---|---|
| 项目技能 `skills/` | 仅 [motion-analysis-improvement](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/skills/motion-analysis-improvement/SKILL.md) | 部分相关：动素增值分析 + 5W2H + ECRS + 动作经济原则 + Excel 输出；**不含优先图、SALBP、节拍/工位数求解、平衡率/SX 计算** |
| 项目 `.claude/skills/` | 仅 `memory-bank` | 否（记忆治理） |
| 全局 `~/.claude/skills/` | 36 个目录（academy-guide、algorithmic-art、architecture-diagram、brand*、canvas-design、docx/pdf/pptx/xlsx、frontend-design、slides、theme-factory、ui-*、webapp-testing 等） | 否（设计与文档类为主，无制造业/工业工程） |
| 本会话可用技能清单 | 含 data-analysis、chart-visualization、business-ops-analysis、deep-research、office-plugin、lark 系列、frontend 系列等 | 否。最接近的是 data-analysis（表格分析）、chart-visualization（图表）、xlsx（表格产出）——都是通用能力，不含线平衡领域规则 |

**结论：当前环境没有可直接参考或使用的"制造行业线平衡规划"Skill。**

### 5.2 差距在哪里

| 缺口 | 具体表现 | 本系统需要的形态 |
|---|---|---|
| 工艺建模 | 无 BOP/优先图/SALBP 的建模与校验方法 | Skill 需定义"工序节点 + 前置边 + 锚点 + 可移动窗口"的抽取规则（从 `t_element` + 工位顺序 + 作业段） |
| 求解方法 | 无 RPWM/Kilbridge-Wester/SALBP-1/2/E 的实现 | 提供确定性启发式脚本（可复现、可测试），而非 LLM 求解 |
| 指标口径 | 无 SX/平衡损失/线效率/节拍负荷的标准公式与边界条件 | 与 `planning-engine.ts` 对齐的公式卡（含单位、取整、并行组处理） |
| ECRS 可执行化 | 现有技能只输出"建议文案"，不产出可校验的编辑操作 | 需"E/C/R/S → PlanEditOp"映射表 + 合法性前置条件 |
| 版本治理 | 无方案版本/基线/对比/回滚流程 | 需与第 4 章一致的工作流说明与检查清单 |
| 工具接口 | 无 PLM/MES/工时标准（MTM/TiCON）对接常识 | 需 BOP/工艺路线导入、WCT/SOS 导出字段映射说明 |
| 评测基线 | 无"好方案/坏方案"样例集 | 需 golden set（含应当被拒绝的倒序方案、凭空省工时方案） |

### 5.3 建议

如需沉淀，建议新建项目技能 `skills/line-balance-harness/`（名称与范围需用户确认），内容包括：

```
SKILL.md                  # 何时用、边界（只做"受约束的方案生成与校验"，不做现场决策）
references/
  constraint-layers.md    # L0–L4 分层与判定规则
  metrics.md              # CT/瓶颈/平衡率/SX/BL/Takt 负荷公式
  ecrs-to-ops.md          # ECRS → PlanEditOp 映射与前置条件
  versioning.md           # 版本树/基线/diff/回滚流程
scripts/
  validate-plan.cjs       # 复用 app/api/dist 的纯函数做 V1–V8 校验
  rpwm-balance.cjs        # 确定性可行解生成（可复现 seed）
assets/
  golden-set/             # 正例/反例方案 JSON
```

注意：该技能**只做 harness 与规则**，不替代 `planning-engine.ts` 这一单一计算真源；脚本应 `require` 编译产物，避免第二套公式。

---

## 6. 实施建议（按风险/依赖排序）

| 优先级 | 事项 | 是否需 DB 授权 | 关键改动点 |
|---|---|---|---|
| P0-1 | 补齐"工艺顺序"派生参考路线 R0 + V2/V3 校验（只读校验，不拦截现有手工编辑，先以"警告"呈现） | 否 | 新增 `plan-constraints.ts`；`t_rule_set` 增 `line_balance_route` 规则键 |
| P0-2 | 工时守恒校验（merge/split/删除后的 Σ 校验） | 否 | `save()` 校验 + 引擎新增 issue |
| P0-3 | Takt 超限纳入送审门禁（或强制豁免理由） | 否 | `assertPublishable` + `review_note` |
| P0-4 | 统一"工位 CT"口径（表格改用 `station_rows[].ct_s`） | 否 | `line-balance-plan-utils.ts`、`LineBalancePlanPage.tsx` |
| P1-1 | 方案 diff / 评分卡 / 全量变更审计 | 否 | 新增只读 API + 复用 `t_audit_log` |
| P1-2 | 平滑指数 SX、平衡损失、工位数显式返回 | 否 | `planning-engine.ts` |
| P1-3 | AI 提案 Harness（DSL + 校验 + 回退 + 审计） | 否（路径 A） | 新模块 `line-balance-ai/`，复用 `LlmGatewayService` 与 `validator.ts` 范式 |
| P2-1 | 优先图一等实体（`t_line_balance_route_node` 或 item 增列） | **是**（`CLAUDE.md` §1.2 白名单 + 书面同意） | 实体 + `migrate.ts` + 白名单 + `db-scope-check` |
| P2-2 | 多设备/跨站共享设备、操作员部分产能、走动距离-时长联动 | 视设计 | 先扩规则与校验，再考虑 DDL |
| P2-3 | 版本号唯一约束、clone 事务化 | 是（索引） | `migrate.ts` |
| P2-4 | 新建 `line-balance-harness` 技能 | 否 | `skills/` |

> 所有涉及生产的迁移、部署、写库均需用户另行书面授权；本轮未执行任何数据库连接与写入。

---

## 7. 附录

### 7.1 代码位置索引

| 主题 | 位置 |
|---|---|
| 派生依赖（无工艺约束） | [planning-engine.ts#L92-L120](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/line-balance-planning/planning-engine.ts#L92-L120) |
| 16 类校验问题 | [planning-engine.ts#L136-L199](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/line-balance-planning/planning-engine.ts#L136-L199) |
| 拓扑时间轴与环检测 | [planning-engine.ts#L201-L242](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/line-balance-planning/planning-engine.ts#L201-L242) |
| 工位 CT（并行阶段取 max） | [planning-engine.ts#L244-L283](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/line-balance-planning/planning-engine.ts#L244-L283) |
| 瓶颈/平衡率/Takt 负荷 | [planning-engine.ts#L308-L331](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/line-balance-planning/planning-engine.ts#L308-L331) |
| 种子方案（每站自动一个 OP） | [service#L112-L172](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/line-balance-planning/line-balance-planning.service.ts#L112-L172) |
| 保存校验与全量替换 | [service#L426-L521](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/line-balance-planning/line-balance-planning.service.ts#L426-L521) |
| 送审/发布/退回门禁 | [service#L807-L856](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/line-balance-planning/line-balance-planning.service.ts#L807-L856)、[#L1124-L1130](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/line-balance-planning/line-balance-planning.service.ts#L1124-L1130) |
| 来源指纹 | [service#L931-L998](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/line-balance-planning/line-balance-planning.service.ts#L931-L998) |
| 复制版本与版号 | [service#L590-L772](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/line-balance-planning/line-balance-planning.service.ts#L590-L772) |
| 删除审计与历史查询 | [service#L522-L585](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/line-balance-planning/line-balance-planning.service.ts#L522-L585)、[#L278-L314](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/line-balance-planning/line-balance-planning.service.ts#L278-L314) |
| 四表 DDL | [migrate.ts#L741-L799](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/scripts/migrate.ts#L741-L799) |
| 发布唯一索引 | [migrate.ts#L1185](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/scripts/migrate.ts#L1185) |
| DTO 字段白名单 | [line-balance-planning.dto.ts#L15-L46](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/line-balance-planning/line-balance-planning.dto.ts#L15-L46) |
| 表格 CT 累加口径 | [line-balance-plan-utils.ts#L196-L224](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/web/src/line-balance-plan-utils.ts#L196-L224) |
| 页面 CT 使用点 | [LineBalancePlanPage.tsx#L721](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/web/src/pages/LineBalancePlanPage.tsx#L721-L721)、[#L1068](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/web/src/pages/LineBalancePlanPage.tsx#L1068-L1068) |
| 现有 AI 建议（文本，不含方案） | [line-balance-suggestions.ts#L45-L162](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/ai-insight/line-balance-suggestions.ts#L45-L162) |
| 三轮确定性校验范式 | [validator.ts#L1-L60](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/modules/ai-suggest/validator.ts#L1-L60) |
| LLM 网关（JSON Schema + 熔断） | [llm-gateway.service.ts#L24-L56](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/ai/llm-gateway.service.ts#L24-L56)、[#L113-L252](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/app/api/src/ai/llm-gateway.service.ts#L113-L252) |
| 数据库白名单（47 张） | [CLAUDE.md#L23-L56](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/CLAUDE.md#L23-L56) |
| 设计口径与决策 | [2026-12-09-line-balance-planning.md](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/handoff/明细/project_management/2026-12-09-line-balance-planning.md)、[2026-12-09-line-balance-planning-scope.md](file:///C:/WorkFile/D/OPEX/04-Digital_development/2026/IE_Motion_Analysis_System/IE_Motion_Analysis_System/memory-bank/decisions/2026-12-09-line-balance-planning-scope.md) |

### 7.2 外部来源

- Siemens Teamcenter 制造流程规划（BOP、时间管理、线平衡）：<https://www.siemens.com/zh-cn/products/teamcenter/solutions/manufacturing-process-planning-data-management/>
- Teamcenter Advanced Assembly Planning（线平衡交互图、超 Takt 可视化、拖拽分配）：<https://www.plm.automation.siemens.com/media/country/engage/Siemens-PLM-Teamcenter-Advanced-Assembly-Planning-fs-29897-A4_tcm47-26602.pdf>
- Teamcenter Manufacturing Easy Plan 2506（线平衡与等待/工作时间可见性）：<https://blogs.sw.siemens.com/teamcenter-manufacturing/2025/07/04/whats-new-in-teamcenter-manufacturing-easy-plan-2506/>
- Tecnomatix Process Designer 线平衡增强（站内拖拽排序、未分配作业视图、多资源视图）：<https://www.plm.automation.siemens.com/en_in/Images/16996_tcm641-82739.pdf>
- DELMIA Process Planning 数据表（工艺计划、标准工时研究、资源间负荷均衡）：<https://www.3ds.com/fileadmin/PRODUCTS-SERVICES/DELMIA/PDF/DM-12869-Process-Planning-Datasheet_HR.pdf>
- DELMIA Apriso 定位为 MES/MOM（非线平衡）：<https://www.goengineer.com/en-us/delmia-apriso>
- Proplanner Assembly Planner（多层工艺、前置图、线平衡、按 Takt 自动平衡与随机种子）：<https://www.advantive.com/products/proplanner/>、<http://proplanner.cloudapp.net/AssemblyPlannerHelp/line_balancing_tab.htm>
- Timer Pro 线平衡（按人数/产量/节拍平衡、拖拽）：<https://www.acsco.com/linebalancing>、<https://www.acsco.com/time-study/>
- 平滑指数定义（SALBP 辅助目标）：<https://pdfs.semanticscholar.org/81a0/b54221e785fb1bbbe291654961de1535ce13.pdf>、<https://journals.sagepub.com/doi/10.1177/1748301817710924>
- SALBP-E 与平滑指数线性化（多目标建模参考）：<http://faratarjome.ir/u/media/shopping_files/store-EN-1482994612-2683.pdf>
- 前置图与 RPWM 的工程应用：<https://pdfs.semanticscholar.org/0270/da59e089981bb910a85d3b022b96a22d7da4.pdf>
- LLM 直接求解约束优化需要确定性 verifier（ConstraintBench）：<https://arxiv.org/pdf/2602.22465v1>
- LLM 端到端组合优化需专门训练才具备可行性保证：<https://papers.neurips.cc/paper_files/paper/2025/file/f0c6c93e1dbff84daf6082fef7e1a094-Paper-Conference.pdf>
- 结构化输出（JSON Schema strict）保证模式一致性：<https://help.openai.com/zh-hans-cn/articles/8555517-function-calling-in-the-openai-api>
- 版本阶段迁移/回滚范式（MLflow Model Registry）：<https://www.mlflow.org/docs/latest/model-registry/>
- PLM 不可变基线快照与变更治理：<https://easihub.com/community/t/baseline-vs-branching-strategies-for-versioning-mcos-in-change-management/19673>
- ISA-95 / B2MML 工艺与运营对象模型（工艺路线/操作的标准表达参考）：<https://reference.opcfoundation.org/specs/OPC-10030/full>

### 7.3 本报告未做的事

- 未修改任何业务代码、未新增表/列、未连接或写入数据库、未部署或重启服务；
- 未执行 `migrate:prod`、`seed` 或手工 SQL；
- 未提交 Git（按 `AGENTS.md` §1.5，提交由人工完成）；
- 第 3 章的 Harness、第 4 章的 diff/评分均为**设计建议**，落地前需按 `CLAUDE.md` 与 `AGENTS.md` 走授权与评审。
