# 线平衡 AI Harness 可评审设计方案

> 版本：v1.0（2026-12-19）
> 适用模块：`app/api/src/modules/line-balance-planning/`
> 上游结论：[线平衡规划模块评估与AI-Harness设计-20261219.md](./线平衡规划模块评估与AI-Harness设计-20261219.md)
> 本文只做设计，不包含 P2 Harness 代码实现；所有"免 DDL / 需授权"判定以 `CLAUDE.md` 白名单为准。

---

## 0. 设计边界（先定死）

1. **LLM 不执行写操作**。LLM 只产出"编辑意图提案"（JSON），由服务端确定性校验、确定性候选生成、人工确认后，走既有 `save` 写路径。
2. **LLM 不产出任何工时数字**。`standard_time_s`、`source_std_time_s`、设备时间、金额、节拍值一律由服务端从 `t_element` / 周期观测 / `motion_standard` 规则计算。
3. **工艺路线优先于一切优化**。路线层不通过 → 提案整体拒绝，不进入评分。
4. **审计只复用 `t_audit_log`**，不新增方案快照表（指标快照进 `after_json.scorecard`）。
5. **既有写路径不改语义**：`save` / `clone` / `submit` / `publish` / `reject` 的守卫、事务、审计保持不变，Harness 只在其外围调用。

---

## 1. LLM 编辑意图协议

### 1.1 操作类型集合

| 操作 `type` | 语义（ECRS 对应） | 必填字段 | 服务端副作用 |
|---|---|---|---|
| `move_item` | 重排/合并前的搬移（R） | `target`（工位+OP+顺序）、`item_key` | 改 `station_id/op_code/station_order/op_order`，工时不变 |
| `move_group` | 成组搬移（R） | `item_keys[]`、`target` | 逐项应用；任一项失败则整组回滚为提案失败 |
| `reorder_station` | 站内重排（R） | `station_id`、`ordered_item_keys[]` | 重写该站 `station_order`，不增删作业 |
| `assign_op` | 人员重新分配（R） | `item_key`、`op_code` | 改 `op_code`，不改变工位 |
| `merge_items` | 合并（C） | `item_keys[]`（≥2）、`label` | 合并为一条作业，时间＝原子项之和（服务端算），生成删除审计 |
| `split_item` | 拆分（S） | `item_key`、`part_count` | 等分时间并生成 `part-*` 作业；不接比例数字 |
| `set_parallel` | 并行重组（C/R） | `item_keys[]`、`parallel_group` | 写 `parallel_group`，要求同站且同 `station_order` 或显式给出阶段 |
| `unset_parallel` | 取消并行（R） | `item_keys[]` | `parallel_group = null` |
| `remove_item` | 取消（E） | `item_key`、`reason_text`（≤200 字） | 仅生成"待人工确认的删除建议"，不直接删除 |
| `add_note` | 说明/风险 | `item_key?`、`note` | 只写入提案 `notes`，不落库 |

**操作对象寻址**：`item_key` 只允许两种形式：

- `src:<source_element_id>:<time_category>`（来源动作 + 人/机侧，跨克隆稳定）
- `id:<item_id>`（仅手工新增作业；禁止用数据库 UUID 生成新实体）

### 1.2 字段定义（提案包）

```json
{
  "proposal_id": "uuid",
  "plan_id": "uuid",
  "baseline_version_no": 3,
  "prompt_version": "LBP-PV1",
  "model": "deepseek-v4",
  "intent": "reduce_bottleneck | improve_smoothness | meet_takt | minimal_change",
  "summary": "≤200字，不含数字指标承诺",
  "operations": [ { "type": "...", "...": "..." } ],
  "ecrs_notes": [ { "method": "E|C|R|S", "targets": ["item_key"], "why": "≤120字" } ],
  "risks": [ "≤120字" ]
}
```

### 1.3 JSON Schema（严格模式，`additionalProperties:false`）

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "LineBalanceProposal",
  "type": "object",
  "additionalProperties": false,
  "required": ["proposal_id", "plan_id", "baseline_version_no", "intent", "operations"],
  "properties": {
    "proposal_id": { "type": "string", "format": "uuid" },
    "plan_id": { "type": "string", "format": "uuid" },
    "baseline_version_no": { "type": "integer", "minimum": 1 },
    "prompt_version": { "type": "string", "maxLength": 32 },
    "model": { "type": "string", "maxLength": 64 },
    "intent": { "enum": ["reduce_bottleneck", "improve_smoothness", "meet_takt", "minimal_change"] },
    "summary": { "type": "string", "maxLength": 200 },
    "operations": {
      "type": "array", "minItems": 1, "maxItems": 40,
      "items": {
        "oneOf": [
          { "type": "object", "additionalProperties": false,
            "required": ["type", "item_key", "target"],
            "properties": {
              "type": { "const": "move_item" },
              "item_key": { "type": "string", "pattern": "^(src:[^:]+:(work|walk|wait|machine)|id:[A-Za-z0-9-]+)$" },
              "target": { "$ref": "#/$defs/target" }
            } },
          { "type": "object", "additionalProperties": false,
            "required": ["type", "item_keys", "target"],
            "properties": {
              "type": { "const": "move_group" },
              "item_keys": { "type": "array", "minItems": 2, "maxItems": 20, "items": { "type": "string" } },
              "target": { "$ref": "#/$defs/target" }
            } },
          { "type": "object", "additionalProperties": false,
            "required": ["type", "station_id", "ordered_item_keys"],
            "properties": {
              "type": { "const": "reorder_station" },
              "station_id": { "type": "string" },
              "ordered_item_keys": { "type": "array", "minItems": 1, "maxItems": 60, "items": { "type": "string" } }
            } },
          { "type": "object", "additionalProperties": false,
            "required": ["type", "item_key", "op_code"],
            "properties": {
              "type": { "const": "assign_op" },
              "item_key": { "type": "string" },
              "op_code": { "type": "string", "maxLength": 16 }
            } },
          { "type": "object", "additionalProperties": false,
            "required": ["type", "item_keys", "label"],
            "properties": {
              "type": { "const": "merge_items" },
              "item_keys": { "type": "array", "minItems": 2, "maxItems": 10, "items": { "type": "string" } },
              "label": { "type": "string", "maxLength": 120 }
            } },
          { "type": "object", "additionalProperties": false,
            "required": ["type", "item_key", "part_count"],
            "properties": {
              "type": { "const": "split_item" },
              "item_key": { "type": "string" },
              "part_count": { "type": "integer", "minimum": 2, "maximum": 6 }
            } },
          { "type": "object", "additionalProperties": false,
            "required": ["type", "item_keys", "parallel_group"],
            "properties": {
              "type": { "const": "set_parallel" },
              "item_keys": { "type": "array", "minItems": 2, "maxItems": 10, "items": { "type": "string" } },
              "parallel_group": { "type": "string", "maxLength": 32 }
            } },
          { "type": "object", "additionalProperties": false,
            "required": ["type", "item_keys"],
            "properties": {
              "type": { "const": "unset_parallel" },
              "item_keys": { "type": "array", "minItems": 1, "maxItems": 10, "items": { "type": "string" } }
            } },
          { "type": "object", "additionalProperties": false,
            "required": ["type", "item_key", "reason_text"],
            "properties": {
              "type": { "const": "remove_item" },
              "item_key": { "type": "string" },
              "reason_text": { "type": "string", "maxLength": 200 }
            } },
          { "type": "object", "additionalProperties": false,
            "required": ["type", "note"],
            "properties": {
              "type": { "const": "add_note" },
              "item_key": { "type": "string" },
              "note": { "type": "string", "maxLength": 200 }
            } }
        ]
      }
    },
    "ecrs_notes": {
      "type": "array", "maxItems": 40,
      "items": {
        "type": "object", "additionalProperties": false,
        "required": ["method", "targets", "why"],
        "properties": {
          "method": { "enum": ["E", "C", "R", "S"] },
          "targets": { "type": "array", "maxItems": 20, "items": { "type": "string" } },
          "why": { "type": "string", "maxLength": 120 }
        }
      }
    },
    "risks": { "type": "array", "maxItems": 20, "items": { "type": "string", "maxLength": 120 } }
  },
  "$defs": {
    "target": {
      "type": "object", "additionalProperties": false,
      "required": ["station_id", "op_code", "station_order", "op_order"],
      "properties": {
        "station_id": { "type": "string" },
        "op_code": { "type": "string", "maxLength": 16 },
        "station_order": { "type": "integer", "minimum": 1, "maximum": 999 },
        "op_order": { "type": "integer", "minimum": 1, "maximum": 999 }
      }
    }
  }
}
```

### 1.4 明确拒绝产出的内容（违反即整体拒绝）

| 禁止输出 | 原因 | 服务端处置 |
|---|---|---|
| `standard_time_s` / `source_std_time_s` / 设备时间 / 金额 | 工时只能来自测量与规则折算 | 提案判 `proposal-time-field`，整包拒绝 |
| 数据库实体字段：`tenant_id`、`plan_id`（非当前）、`item_id`（新实体）、`status`、`created_by`、`version_no` | 防越权/越版本 | 整包拒绝 |
| SQL/DDL/表名/列名/接口路径 | 防注入与越权 | 整包拒绝并告警 |
| 新建工位、删改工位主数据、修改任务 Takt | 主数据与合同口径 | 整包拒绝 |
| 直接给出"平衡率提升 X%/节省 Y 秒"等指标承诺 | 指标由引擎计算 | 丢弃该文本字段，保留提案主体 |
| 超过 40 条操作或单组 >20 项 | 防止不可评审的巨型提案 | 整包拒绝 |

### 1.5 与既有 ai-suggest 校验范式对齐

| ai-suggest 既有做法 | 本 Harness 对应 |
|---|---|
| `validator.ts` 三轮 R1/R2/R3 + `Disposition = pass/drop/downgrade_s/flag` | 复用同一处置枚举：`pass/drop_op/reject_proposal/flag` |
| LLM 数字字段一律剥离（`est_save_s`、`annual_yuan` 由服务端算） | 协议不设时间字段；服务端从 `source_element` 重算 |
| `extractJsonArray` 容忍 markdown 围栏、解析失败重试 1 次（`ai-suggest.service.ts`） | 新增 `extractJsonObject`，同一容错策略，重试 1 次 |
| `validation_trace` 落库（`t_ai_suggestion.validation_trace`） | 提案校验轨迹写 `t_audit_log.after_json.validation_trace` |
| `PROMPT_VERSION = 'PV2'` 随提案落库 | 提案带 `prompt_version`（如 `LBP-PV1`），进审计 |
| 动态枚举白名单（waste_type、factor 六档） | 工位/OP/并行组/阶段全部从当前方案动态生成白名单 |
| `AI_ENABLED` + `AI_SUGGEST_ENABLED` 双开关、`LlmGateway` 熔断 | 新增独立开关（见 §5），共用 `LlmGateway` |

复用文件：`app/api/src/modules/ai-suggest/validator.ts`、`app/api/src/modules/ai-suggest/ai-suggest.service.ts`、`app/api/src/ai/llm-gateway.service.ts`。

---

## 2. 约束分层的落地映射

| 层 | 约束 | 数据/规则来源 | 落点 | 免 DDL / 需授权 |
|---|---|---|---|---|
| L0 事实 | 来源快照指纹一致、工位存在、要素引用有效、作业时间＝来源折算 | `t_element`、`t_cycle_observation`、`t_task_station`；`loadSourceSnapshot()` | `line-balance-planning.service.ts`、`plan-constraints.ts::validateTimeConservation` | **免 DDL**（已实现） |
| L0 事实 | 手工作业必须有明确来源或注明手工 | `t_line_balance_plan_item.source_element_id` | 同上 | **免 DDL** |
| L1 工艺路线 | 跨工位阶段顺序（来源工位 `seq_no`） | `t_task_station.seq_no` | `plan-constraints.ts::validateRouteOrder`（`route-stage-order`） | **免 DDL**（已实现） |
| L1 工艺路线 | 纯设备工位锚点 + 规则追加锚点 | `t_task_station.operation_mode`；规则键 `line_balance_route`（当前**不在** `RULE_CODES`，服务端 try/catch 回落默认） | `normalizeRouteRule()` / `anchorSourceOf()` | **免 DDL**；加规则文件/码→代码变更；写 `t_rule_set` 行→**DML 授权** |
| L1 工艺路线 | 显式前置边（优先图）、可移动窗口、工序节点 | 无表；`t_line_balance_plan_dependency` 仍是派生缓存 | 需新增 `t_line_balance_route_node` / `t_line_balance_route_edge`，并把 `t_line_balance_plan_dependency` 改为引用 | **需授权（新表）** |
| L2 资源排程 | 同 OP 并行冲突、同站顺序冲突、纯设备站隔离 | 方案作业行 | `planning-engine.ts`（`operator-parallel-conflict` / `station-order-collision` / `machine-only` 隔离） | **免 DDL**（已实现） |
| L2 资源排程 | 工位产能/设备可用性/夹具限制 | 无表 | 建议新增 `t_line_balance_station_capacity`，或先落规则键 `line_balance_capacity` | 表→**需授权**；规则→**免 DDL + DML 授权** |
| L2 资源排程 | OP 数量上限、单人不可并行 | `t_line_balance_plan_op`；`AI_BATCH_CEILING` 类参数 | 引擎 + 新规则键 `line_balance_compliance` | 规则→**免 DDL + DML 授权** |
| L3 组织合规 | 编辑/送审/发布权限 | RBAC：`element:write`、`suggestion:generate` 等 | `@RequirePermission` + `assertPlanEditor/findReadableTask` | **免 DDL**；新增 `line_balance:ai_propose/accept` 需权限种子→**DML 授权** |
| L3 组织合规 | 红线关键词、动作经济性 | 规则键 `redline_keywords`、`motion_economy` | `RulesService.getActive()` | **免 DDL**（已存在） |
| L3 组织合规 | 班次/工会/安全上限 | 无 | 新规则键 `line_balance_compliance` | **免 DDL + DML 授权** |
| L4 目标 | 客户 Takt 门禁、瓶颈不得超节拍 | `t_line_balance_plan.takt_s` | `plan-constraints.ts::validateTaktFeasibility`（`over-takt`） | **免 DDL**（已实现） |
| L4 目标 | 平衡率/SX 阈值、改善幅度下限 | 无 | 新规则键 `line_balance_objectives` | **免 DDL + DML 授权** |
| L4 目标 | 方案评分卡权重 | 无 | 同上规则键的 `scorecard` 段 | **免 DDL + DML 授权** |

> 规则文件目录：`app/config/rules/`；规则码清单：`app/api/src/core/rules/rules.service.ts::RULE_CODES` / `FILE_NAMES`；规则表：`t_rule_set`（已白名单，写入属 DML）。

---

## 3. 校验器清单

判定模块建议：新增纯函数 `app/api/src/modules/line-balance-planning/plan-proposal-validator.ts`，输入 `Proposal + 当前方案 bundle + 快照 + 规则`，输出 `{ ok, violations[], operations_normalized[] }`。所有结构化校验在 `preview` 之前执行一次，`save` 前再执行一次（防止两次请求之间方案被改）。

| 违规码 | 层 | 判定逻辑 | 触发 | 提案处置 |
|---|---|---|---|---|
| `proposal-schema` | 协议 | JSON Schema 严格校验失败 | 解析后 | 整包拒绝（fail-closed） |
| `proposal-time-field` | 协议 | 出现任何时间/金额字段 | 解析后 | 整包拒绝 |
| `proposal-entity-field` | 协议 | 出现租户/状态/版本/新 item_id 等 | 解析后 | 整包拒绝 |
| `proposal-ref` | L0 | `item_key` 不在当前方案；`station_id/op_code` 不在白名单 | 提案入口 + preview | 整包拒绝 |
| `proposal-dup-target` | L2 | 同一 `(station, station_order)` 冲突且未声明并行组 | preview | 丢弃冲突操作（`drop_op`），其余继续 |
| `route-stage-order` | L1 | 来源阶段 a<b 但计划工位 a>b | preview / submit / publish | 整包拒绝 |
| `route-anchor-moved` | L1 | 锚点作业离开来源工位 | preview / submit / publish | 整包拒绝 |
| `route-window` | L1 | 作业移出规则允许窗口（需 `line_balance_route.window`） | preview | 越窗恩操作降级为提示（`flag`） |
| `time-conservation` | L0 | 同一来源动作人员/设备工时合计 ≠ 来源标准时间（±0.01s） | preview / submit / publish | 整包拒绝（合并/拆分后必须守恒） |
| `proposal-merge-source` | L0 | `merge_items` 跨来源动作或跨人/机侧 | preview | 整包拒绝 |
| `proposal-split-count` | L0 | 拆分件数越界或拆后时间 < 0.01s | preview | 整包拒绝 |
| `proposal-delete-no-reason` | L3 | `remove_item` 缺 `reason_text` | 提案入口 | 丢弃该操作 |
| `operator-parallel-conflict` | L2 | 同一 OP 同一阶段被并行占用 | preview / submit / publish | 整包拒绝 |
| `station-order-collision` | L2 | 同站同顺序且并行组语义冲突 | preview / submit / publish | 整包拒绝 |
| `dependency-cycle` | L2 | 派生依赖成环 | preview / submit / publish | 整包拒绝 |
| `over-takt` | L4 | 全线瓶颈 > Takt（±0.01s） | preview / submit / publish | 整包拒绝（不可发布） |
| `objective-regression` | L4 | 评分低于基线（按意图：改善类必须 ≥0） | 评分后 | 降级为"建议但不推荐"（`flag`），交人工决策 |
| `proposal-budget` | 治理 | 操作数/影响作业数超上限 | 解析后 | 整包拒绝 |

**触发时机与既有机制的关系**：`preview` 返回 `analysis.issues`（表格/图表即时提示）；`submit`/`publish` 由 `assertPublishable()` 依据同一 `issues` 阻断；因此新增违规码只要进入 `issues` 就自动获得门禁能力，无需改送审/发布代码。

---

## 4. 可行域生成（确定性部分）

**选择：固定工位数 + 最小化瓶颈/SX 的启发式为主，固定节拍模式为辅。**

- **主模式（改善）**：工位数 `m = 基线 station_rows.length` 固定（不增站），目标 `min (瓶颈, SX, 改动量)` 字典序；因为线平衡改善通常不允许随意增产线工位。
- **辅模式（满足 Takt）**：`m` 从理论下界 `ceil(Σct / Takt)` 起递增，找到首个可行解；仅在"客户节拍已确认且允许调整工位数"时启用。

**算法（纯 TS，`plan-feasible-generator.ts`）**：

1. 路线节点按 `(stage desc, ct desc, item_key)` 排序（确定性 tie-break）。
2. LPT 贪心：每个节点放入"允许窗口内当前负载最小的工位"；锚点固定；并行组保持基线阶段关系。
3. 局部改进：有界次数（默认 200）做单节点迁移/两节点交换，仅在 `瓶颈` 下降或 `SX` 下降且 `瓶颈` 不升时接受。
4. 停止条件：达到下界 `max(最大节点 ct, ceil(Σct/m))` 或迭代预算用完。

**候选数量**：3 个，均带确定性种子与来源：

| 候选 | 生成方式 | 用途 |
|---|---|---|
| `balance-first` | 主模式，目标 SX | 默认推荐 |
| `takt-first` | 辅模式，目标最小工位 | 客户节拍刚性时 |
| `minimal-change` | 只做必要的跨站搬移（改动条数上限） | 落地成本优先 |

LLM 只在这 3 个候选之上做选择/解释/ECRS 说明，或提出额外操作序列，**不允许自行计算指标**。

**不可行回报**（显式，不兜底造解）：

```json
{
  "feasible": false,
  "reason_code": "takt_below_node_time | route_window_blocked | station_capacity_exceeded",
  "lower_bound_s": 41.2,
  "blocking_items": ["src:e12:work"],
  "suggested_human_action": "确认是否允许增加 1 个工位或调整工序窗口"
}
```

---

## 5. 调用与回退

| 关注点 | 设计 | 落点 |
|---|---|---|
| 结构化输出 | `LlmGateway.chat({ responseFormat: { type:'json_schema', strict:true, schema } })`；推理模型加 `disableThinking:true` | `app/api/src/ai/llm-gateway.service.ts` |
| 超时 | 新配置 `AI_LINE_BALANCE_TIMEOUT_MS`（默认 60000，1..2147483647） | `core/config/configuration.ts` |
| 开关 | `AI_LINE_BALANCE_ENABLED` 独立开关（默认 false）+ 沿用 `AI_ENABLED` | 同上 |
| 熔断 | 复用 `LlmGateway` 连续失败熔断 10 分钟；熔断中直接返回确定性候选 | `llm-gateway.service.ts` L105-L120/L245 |
| 解析 | `extractJsonObject`（容忍围栏）→ Schema 校验 → 失败重试 1 次（共 2 次） | 新 `plan-proposal.parser.ts`，复用 `ai-suggest` 的 `extractJsonArray` 风格 |
| 解析失败 | 返回 `{ source:'deterministic_only', warning:'proposal_parse_failed' }`，仍给 3 个确定性候选 | 提案编排服务 |
| 软回退 | 仅"叙事类"字段（summary/risks/notes）缺失或超长时丢弃；结构类操作一律不软回退 | 校验器 |
| fail-closed 边界 | Schema/引用/路线/工时守恒/Takt 任一失败 → 不生成可执行提案，**绝不写入** | 提案编排服务 + `save` 二次校验 |
| 用量 | `usage: { feature:'line_balance_proposal', ... }` 写 `t_ai_usage_event`；月度上限沿用 `aiMonthlyTokenLimit` | `ai/ai-usage.service.ts` |
| 审计 | 每次调用写 `t_audit_log`：`line_balance_plan_ai_propose`，`after_json` 含 model/prompt_version/proposal_hash/violations/scorecard | `POST :planId/ai-proposals`（已实现） |

> 说明：`LlmUsageContext.feature` 当前枚举为 `waste_analysis | improvement_suggestion`，新增 `line_balance_proposal` 属代码变更（枚举扩展），不需要 DDL。

---

## 6. 评分卡

### 6.1 评分维度与权重

先过硬门槛（§3 全部 blocking 违规），再算加权分（0–100）：

| 维度 | 权重 | 归一化方式（候选 vs 基线） | 数据来源 |
|---|---|---|---|
| 瓶颈改善 | 35 | `clamp((base-bottleneck - cand-bottleneck) / base-bottleneck, -1, 1) * 50 + 50` | `analysis.line_bottleneck_s` |
| Takt 达成 | 20 | `cand-takt_load ≤ 100%` 得 100；每超 5% 扣 10 分，最低 0 | `analysis.takt_load_pct`、`takt_s` |
| 平滑指数 | 20 | `clamp((base-SX - cand-SX) / max(base-SX, 1), -1, 1) * 50 + 50` | `analysis.smoothness_index` |
| 工位平衡率 | 15 | `clamp((cand - base) / max(base, 1), -1, 1) * 50 + 50` | `analysis.station_balance_rate` |
| 改动成本 | 10 | `100 - min(100, 改动作业数 × 5 + 跨站搬移数 × 3)` | `plan-diff.ts` 的 `counts` |

- 与既有指标关系：四个指标全部来自 `analyzeLineBalancePlan()`，与表格/平衡图同源；评分本身**不产生新指标**。
- 同分时排序：`intent` 匹配优先 → 改动成本低优先 → `proposal_id` 字典序。
- `objective-regression`：改善类意图下总分低于基线 → 标记"不推荐"，但不阻断人工采纳。

### 6.2 评分快照进审计

`POST /tasks/:taskId/line-balance-plans/:planId/ai-proposals` 的 `after_json` 结构：

```json
{
  "outcome": "proposed",
  "model": "deepseek-v4",
  "prompt_version": "LBP-PV1",
  "proposal_hash": "sha256:...",
  "ops_count": 7,
  "summary": "...",
  "violations": ["route-window"],
  "metrics": {
    "line_bottleneck_s": 42.1,
    "takt_load_pct": 95.7,
    "station_balance_rate": 88.4,
    "operator_balance_rate": 90.2,
    "smoothness_index": 11.3,
    "elapsed_s": 60.5,
    "issue_count": 1
  },
  "scorecard": { "total": 82.5, "dimensions": { "bottleneck": 90, "takt": 100, "smoothness": 70, "balance": 80, "change_cost": 70 } }
}
```

采纳时 `outcome=accepted`，弃用时 `outcome=discarded`；三种事件都进 `t_audit_log`，`entity='line_balance_plan'`、`entity_id=plan_id`。

---

## 7. 版本与治理

### 7.1 提案 → 草稿版本

```
LLM 提案(不写库)
  → 服务端校验/候选/评分
  → 人工在"AI 提案"面板查看 3 个候选 + 违规/评分
  → 采纳：服务端调用 clone() 生成新草稿版本 v(N+1)
        → 将操作转换为 SaveLineBalancePlanDto
        → 调用既有 save()（校验 + 事务 + 删除审计 + save 审计）
  → 弃用：只写 ai_discard 审计，不产生版本
```

关键约束：

- **每个提案对应一个新版本**（clone），不覆盖已送审/已发布版本；`published` 不可编辑（既有守卫）。
- 提案采纳后仍可继续人工微调，最终由人 `submit` / `publish`。
- `version_no` 由 `nextPlanVersion()` 在事务内 `MAX+1 WITH (UPDLOCK, HOLDLOCK)` 生成，不会撞号。

### 7.2 diff 与审计串联

| 阶段 | 接口/方法 | 留痕 |
|---|---|---|
| 提案生成 | `POST :planId/ai-proposals`（proposed） | `ai_propose` + scorecard + violations |
| 采纳落草稿 | `clone()` + `save()` | `clone`（parent_plan_id）+ `save`（before/after 指标与删除计数） |
| 方案对比 | `GET :planId/diff?baseline=<planId>` | 只读，不写审计 |
| 送审 | `submit()` | `submit`（status + 指标） |
| 发布 | `publish()` | `publish`（superseded 方案/版本） |
| 弃用/退回 | `ai-proposals`(discarded) / `reject()` | `ai_discard` / `reject`（review_note） |

### 7.3 人工签核点

1. **采纳提案**（编辑者）：决定是否把 AI 候选落到新草稿。
2. **送审**（编辑者）：确认工艺路线、工时守恒、节拍均通过。
3. **发布**（审批者）：`element:approve` 类权限，最终签核。
4. **弃用/退回**（审批者）：填写原因，形成可追溯的负样本。

---

## 8. 评测

### 8.1 Golden set 构造

- 位置：`deliverables/line-balance/eval/fixtures.json`（与 `deliverables/ai-segment/eval` 同构）。
- 规模：首批 12 个真实任务（脱敏）+ 4 个合成边界（并行组、纯设备站、锚点、多 OP）。
- 真值：**人工规划师实际发布过的两版方案（vN → vN+1）**，不是 AI 生成结果；每条记录 `task_id`、`source_fingerprint`、`baseline_plan_id`、`ground_truth_plan_id`、`labeler`、`labeled_at`。
- 禁止：用 AI 候选反向生成真值；占位 labeler 一律判 `SKIPPED`（沿用 `run-eval-gate.cjs` 纪律，退出码 78）。

### 8.2 验收指标

| 指标 | 目标 | 计算 |
|---|---|---|
| 硬约束通过率 | 100% | 所有候选 `route-* / time-conservation / over-takt` 违规数为 0 |
| 提案可执行率 | ≥ 98% | Schema + 引用 + 白名单通过的操作占比 |
| 工时守恒 | 100% | 采纳后 `time-conservation` 违规 = 0 |
| 指标不劣化 | 100% | 采纳后瓶颈不高于基线；SX 不高于基线 |
| 与人工方案差距 | top-1 在人工最优的 5% 内 | `scorecard.total` 对比 |
| 解析失败率 | < 2% | `proposal_parse_failed / total_calls` |
| 人工评审通过率 | ≥ 70% | 标注"是否可接受" |

### 8.3 防止回归

- 新增 `npm run test:line-balance-proposal`（纯函数：Schema/校验/候选/评分）。
- 新增评测脚本并挂入门禁：`node scripts/gates/run-eval-gate.cjs --enforce`（现有 `test:eval` 已绑定 `app/web/tools/eval-ai-segment.cjs`，需扩展为通用评测器或新增 `run-line-balance-eval-gate.cjs`）。
- 结果 JSON 落到 `deliverables/gates/eval/<timestamp>.json`，与上一版比对，`total` 下降 > 5% 判失败。
- 固定随机种子 + 固定 fixtures + 固定 `prompt_version`；`prompt_version` 变更必须重跑评测并留档。

---

## 9. 分期实施计划

| 批次 | 交付物 | 依赖 | 需授权 | 验收 |
|---|---|---|---|---|
| **A. 协议与校验** | `plan-proposal.types.ts`、`plan-proposal-validator.ts`、`plan-proposal.parser.ts`、Schema JSON、单测 | 现有 `plan-constraints.ts` / `planning-engine.ts` / `plan-diff.ts` | 无（纯代码） | `test:line-balance-proposal` 全绿；违规码覆盖 §3 全部 |
| **B. 可行域与评分** | `plan-feasible-generator.ts`、`plan-scorecard.ts`、候选/评分单测 | A；`analyzeLineBalancePlan()` | 无 | 固定工位数/固定节拍模式各 3 候选；不可行显式回报 |
| **C. AI 编排与入口** | 提案编排服务、`ai-proposals` 扩展（候选/评分字段）、`AI_LINE_BALANCE_*` 配置、`LlmUsageContext.feature` 扩展 | A/B；`LlmGateway` | 环境变量属配置变更（非 DDL）；模型/数据出境需安全确认 | 解析失败软回退、熔断、超时用例；审计字段齐全 |
| **D. 前端提案面板** | 只读候选对比（复用 `diff` 接口）、采纳/弃用按钮 | C；现有 `LineBalancePlanPage` | 无 | 手工验收：采纳生成新草稿；弃用只留审计 |
| **E. 路线/资源结构化** | `t_line_balance_route_node`、`_edge`、`_station_capacity`、迁移脚本、优先图导入 | 产品确认 BOP 数据来源 | **需授权（新表/迁移/CLAUDE.md）** | 迁移演练 + `ops:db-scope-check` + 路线用例 |
| **F. 评测与门禁** | golden set、评测器、`--enforce` 门禁、报告归档 | A–D；人工标注真值 | 无（数据脱敏） | 首轮评测报告；回归红线生效 |

批次 A–B 可并行开发；C 依赖 A/B；E 可独立于 C 先行；F 在 C 完成后启动。

---

## 10. 需要授权的项（单独列示，未获确认前不得实施）

### 10.1 数据库结构（DDL）

| 项 | 内容 | 影响 |
|---|---|---|
| 新表 `t_line_balance_route_node` | 工序节点：`node_id、tenant_id、task_id、stage_no、name、anchor、source_element_id` | 支撑显式优先图与可移动窗口 |
| 新表 `t_line_balance_route_edge` | 前置边：`edge_id、tenant_id、task_id、from_node_id、to_node_id、kind` | 替代派生的 `t_line_balance_plan_dependency` 缓存 |
| 新表 `t_line_balance_station_capacity` | 工位产能/设备/夹具约束 | 资源层校验 |
| 新列 `t_line_balance_plan_item.route_node_id` | 作业挂接路线节点 | 需回填存量数据 |
| 唯一索引 `(tenant_id, task_id, version_no)` | 版本号数据库级兜底 | 需先清理历史重复版本 |

> 以上任一实施前需更新 `CLAUDE.md` 白名单并人工签署。

### 10.2 规则数据（DML，非 DDL）

| 项 | 内容 |
|---|---|
| `line_balance_route` | 写入 `t_rule_set`（当前仅代码内可选读取，未注册 `RULE_CODES`）；需同时把码加入 `RULE_CODES`/`FILE_NAMES` 并新增 `app/config/rules/line_balance_route.json` |
| `line_balance_compliance` | 班次/安全/OP 上限 |
| `line_balance_objectives` | 平衡率/SX 阈值与评分权重 |

### 10.3 配置与安全

| 项 | 内容 |
|---|---|
| `AI_LINE_BALANCE_ENABLED` / `AI_LINE_BALANCE_TIMEOUT_MS` | `app/api/.env` 配置；密钥不得入库/入仓 |
| 模型端点与数据出境 | 需安全/合规确认；建议沿用现有 `AI_LLM_*` 专用端点 |
| LLM 调用配额 | 月度 token 上限与 `t_ai_usage_event` 计量口径确认 |

### 10.4 权限

| 项 | 内容 |
|---|---|
| `line_balance:ai_propose` / `line_balance:ai_accept` | 新增权限码与角色映射（种子数据 DML） |
| 审批发布权限 | 复用现有发布权限；如新增需权限中心确认 |

---

## 11. 参考与代码索引

| 主题 | 文件 |
|---|---|
| 引擎/指标/违规 | `app/api/src/modules/line-balance-planning/planning-engine.ts` |
| 路线/工时/Takt 约束 | `app/api/src/modules/line-balance-planning/plan-constraints.ts` |
| 方案服务（预览/保存/送审/发布/审计/提案入口） | `app/api/src/modules/line-balance-planning/line-balance-planning.service.ts` |
| 控制器路由 | `app/api/src/modules/line-balance-planning/line-balance-planning.controller.ts` |
| DTO | `app/api/src/modules/line-balance-planning/line-balance-planning.dto.ts` |
| 版本 diff | `app/api/src/modules/line-balance-planning/plan-diff.ts` |
| 规则注册 | `app/api/src/core/rules/rules.service.ts` |
| LLM 网关 | `app/api/src/ai/llm-gateway.service.ts` |
| AI 建议校验范式 | `app/api/src/modules/ai-suggest/validator.ts`、`ai-suggest.service.ts` |
| AI 用量 | `app/api/src/entities/ai-usage-event.entity.ts`（`t_ai_usage_event`） |
| 审计表 | `app/api/src/entities/audit-log.entity.ts`（`t_audit_log`） |
| 方案实体 | `app/api/src/entities/line-balance-plan.entity.ts`、`-op`、`-item`、`-dependency` |
| 评测门禁 | `scripts/gates/run-eval-gate.cjs`、`app/web/tools/eval-ai-segment.cjs` |
| 既有线平衡设计 | `handoff/明细/project_management/2026-12-09-line-balance-planning.md`（§14 同源口径） |
