# IE 分析→改善闭环 链路梳理与优化建议

> 架构评审报告（只读分析，未改任何代码/数据/git）
> 评审人：架构师（Gao）· 基于 fe-explorer / be-explorer 两份独立探索简报，关键结论已抽查源码复核。
> **路径勘误**：简报中后端路径写作 `app/server/src/...`，实际为 `app/api/src/...`（行号一致，以下统一按实际路径引用）。其余抽查点（element_ids 空串、ai_suggestion_id 混用、ai-suggest 不消费 t_ai_waste_finding、LLM 30s AbortController、AiWastePage 二次拉 /analysis）均与简报一致，无「待复核」项。
> **对齐说明**：本报告初稿基于 2026-11-23 前的探索口径，其中未与 2026-11-24 当日已落地改造（T37/T38/T41，见 handoff/02-任务看板.md）对齐的部分（含直接冲突项），已在 §2（级联失效链）、§3.5、§4(c)、§6、§7 修订并逐条标注。

---

## 1. 现状逻辑关系（真实拓扑）

### 1.1 三条平行生产者线 + 两套闭环 + 4 个 t_improvement 写入口

```mermaid
flowchart TB
  subgraph STEP1["① 事实层 · AnalysisPage (#/analysis/:id)"]
    A1["GET /stations/:id/analysis<br/>engine.ts analyzeStation<br/>(elements/metrics/wastes/pending/outliers)"]
  end

  subgraph PROD["三条平行生产者线（互不消费，仅共享 analyzeStationAtVersion）"]
    P1["规则建议线 suggestions.generateCandidates<br/>即时计算 · 不落库 ⚠断链①<br/>adopt→t_improvement 无溯源ID"]
    P2["AI浪费线 ai-waste.generate<br/>→ t_ai_waste_finding + t_ai_waste_issue<br/>⚠断链② issue.finding_id 恒 null<br/>settle→t_improvement ⚠断链③ element_ids=''"]
    P3["AI建议线 ai-suggest.generate<br/>输入=analyzeStationAtVersion 要素<br/>+ 规则引擎 wastes ❗不读 t_ai_waste_finding<br/>→ t_ai_suggestion（仅 waste_type+element_ids）<br/>adopt→t_improvement"]
  end

  subgraph LOOP_NEW["新闭环 · CasesPage (#/cases/:id)"]
    C1["improvement-cases<br/>from-rule / promote(吃 P2+P3) / 手工建<br/>UQ(tenant,producer,source_ref,bol_version)<br/>5W1H补全+ECRS → review(accepted)"]
  end

  subgraph LOOP_OLD["旧闭环 · ImprovementsPage（全局顶栏）"]
    I1["t_improvement 状态机<br/>待实施→进行中→已完成→已验证<br/>owner/due/actual_measure 编辑"]
  end

  subgraph STEP5["⑤ 对比层 · ComparePage"]
    V1["compare.service compareVersions<br/>同来源线最近两版本 ΔCT<br/>❗只读 t_improvement.element_ids<br/>不消费 Case.verify 的 after_ct ⚠断链⑤"]
  end

  A1 --> P1 & P2 & P3
  P1 & P3 -->|adopt 直写| T["t_improvement 写入口×4"]
  P2 -->|settle 直写（前端已无UI·死代码）| T
  C1 -->|review accepted 写 imp_id=IMP-uuid32| T
  P2 & P3 -->|promote| C1
  P1 -->|from-rule| C1
  C1 -->|verify: after_ct/effect_gap| V0["效果验证·口径A"]
  T --> I1 --> V1
  T -.只读 element_ids.-> V1
  V0 -.两套并行，可能不一致 ⚠断链⑤.-> V1
  A1 -.对象敏感: desc 文本标记 ⚠断链⑥.-> A1
```

**核心结论**：系统存在「三条生产者线并行、两套闭环并行、四个写入口并存」的冗余拓扑。`t_improvement_case`（CasesPage）已是设计上唯一汇聚三条生产者线的决策载体（`improvement-cases` 模块 import Suggestions+AiSuggest+AiWaste，经 promote/from-rule 收口，review 后写 t_improvement），但旧通道（各自 adopt/settle 直写 t_improvement）并未下线，导致两条路径同时活着、互相绕。

### 1.2 页面职责与数据源矩阵

| 页面 | 步骤/入口 | 主数据源（接口） | 渲染的重复区块 | 与他页重复 |
|---|---|---|---|---|
| AnalysisPage | ①分析结果 | GET /stations/:id/analysis + /versions + /lines/:id/analysis + /improvements | 规则浪费 tag(L213)、动作要素明细4列(L235)、对象敏感要素(L303)、改善任务只读摘要(L351) | 浪费表↔②；要素表↔②；t_improvement↔④⑤顶栏 |
| AiWastePage | ②浪费识别 | GET /ai-waste/latest + /items + **再拉一次 GET /analysis**(L143) | 规则浪费基线表(L473-505)、动素增值分析8列(L566-596)、5W2H前端派生表(L598-626) | 浪费基线↔①tag；动素表↔①明细；/analysis 大 payload 拉两次 |
| AiSuggestionsPage | ③AI建议 | GET /ai-suggestions + POST /generate(5s轮询) | 建议卡片、R1-R8 否决码(L505-515)、批次状态条+轮询 | 否决码↔④；状态条同构↔②；five_w 后端有字段前端不展示 |
| CasesPage | ④改善闭环 | t_improvement_case 全链路 | 5W1H编辑、actuals回填、verify、R1-R8(L25-34) | R1-R8↔③；owner/due/actual_measure↔顶栏Improvements |
| ImprovementsPage(顶栏) | 全局改善任务 | t_improvement | 全表+owner/due/actual_measure编辑弹窗+状态推进+建议书before/after_ct(L345-349) | 同字段双写↔④ |
| ComparePage | ⑤改善对比 | GET /stations/:id/compare | ΔCT/配对/年化+AI差异解读 | 效果验证口径与④verify并行 |

另：`aiWaste.settle` 在 api.ts 有定义、前端无 UI 入口（死代码，疑被 CasesPage promote/review 取代）；Breadcrumb.tsx:19-37 缺 cases 标签。

---

## 2. 问题根因归因（用户 4 现象 → 代码根因）

### 现象 1：「对象敏感要素 · 17 条」人工确认量大

| 根因 | 位置 | 分类 |
|---|---|---|
| 8 个高频动作词表（按/压/推/拉/插/拔/拿取/放置）× BOL 拆解要素天然高频，凡 `va_confidence!=='human'` 全部入列 | app/web/src/pages/AnalysisPage.tsx:97-103（前端派生，**后端无此概念**） | 设计取舍（保守召回） |
| RV3.66 起 8 类「默认判定保留、不进待复核队列」，改为单独卡片，但卡片只有逐条确认，无批量通道 | AnalysisPage.tsx:303 对象敏感区块 + POST /elements/:id/va-confirm 单条接口 | 交互缺陷（Bug-轻） |
| 确认状态靠在 `desc` 写 `[VA确认|...]` 文本标记，脆弱且不可索引，无法做「已确认默认隐藏」之外的可靠状态查询 | app/api/src/modules/elements/elements.service.ts:350/367 | 设计取舍（断链⑥，零 DDL 换取的临时方案） |

**定性**：非 Bug，是「保守召回 + 无批量交互」叠加。**注意铁律**：VA 非绝对口径不可动，减负只能做在交互层与词表置信度分层（后者属口径变更）。

### 现象 2：进入浪费识别即见「识别失败 / This operation was aborted」

| 层 | 根因 | 位置 |
|---|---|---|
| LLM 超时 | AbortController 30s（AI_TIMEOUT_MS 默认 30000），ai-waste maxTokens 随要素数增，长输入超时；2026-11-27 两次实测延时 30006/30012ms 且 error_code=TIMEOUT，确认本地计时器主动 abort | app/api/src/ai/llm-gateway.service.ts、app/api/src/core/config/configuration.ts |
| 错误透传 | 失败 catch 把 error 原文（Node AbortError 英文）直接写 batch.status=failed + error 原文，抛 503 | app/api/src/modules/ai-waste/ai-waste.service.ts:317-322 |
| 展示层 | mount 拉 /ai-waste/latest 命中上一轮 failed 批次，失败文案直显英文原文，且历史失败与「当前无结果」不区分、占首屏 | app/web/src/pages/AiWastePage.tsx:412-415 |

**定性**：Bug（体验层——原始英文错误透传给终端用户）+ 配置问题（30s 超时对大要素数不足）。failed 批幂等复用（doGenerate :287-297）本身是**好设计**，保留。注意：前端 api.ts request() 无超时（:103-139）与本现象无关——abort 发生在服务端 LLM 网关，勿修错层。

**级联失效链（改造前，用户现象 2/3/4 同源）**：LLM 30s 超时 → batch failed 被持久化（error=英文原文）→ 用户下次进页，mount 拉 /ai-waste/latest 命中**历史失败批次** → findings 为空 → 旧 5W2H 表因渲染条件 `{w2hRows.length > 0}`（改造前 AiWastePage.tsx:599；数据源 `w2hRows = findings.map(...)`）**整块隐藏**；而「动素增值分析」表数据源是独立的 GET /stations/:id/analysis，与识别批次成败无关；措施清单按 T41 已按设计移出本页（统一在 ③/④），识别失败时该链路无输入。**T45 已修复展示层**：删除重复动素表，问题卡片逐条显示 5W2H，缺项标“待补充”，最新失败批次自动保留同任务/来源线的历史结果并提供失败批次重试；后端超时规范化与性能优化仍见 §4(b)。

### 现象 3：「动素增值分析」两页重复

- AnalysisPage 动作要素明细（L235，analysis.detail，4 列）与 AiWastePage 动素增值分析（L566-596，analysis.elements，8 列 + 前端静态 THERBLIG_GROUP 映射 L55-61）**各渲染一份**，且两页 mount 各拉一次同一 GET /stations/:id/analysis 大 payload（AiWastePage:143）。
- AiWastePage 注释（L273）明示 5W2H 表「不含措施」——措施生成被设计在 ai-suggest / cases，用户以为缺失，实际是**链路没引导**。

**定性**：重复建设（结构问题），不是 Bug。

### 现象 4：「AI 生成的改善清单与识别出来的浪费有无关联？」

**准确结论：数据层无直接关联，仅存在弱语义关联。证据：**

1. ai-suggest 的 LLM 输入 `loadStationContext`（app/api/src/modules/ai-suggest/ai-suggest.service.ts:872-883）= `analyzeStationAtVersion` 的 active 要素 + **规则引擎 wastes（analysis.wastes）**，**完全不读 t_ai_waste_finding / t_ai_waste_issue**（已复核 ：879/:918 两处均 map 自 analysis.wastes）。即 AI 建议基于「规则引擎浪费 + 要素事实」生成，AI 浪费识别的产出与建议生成**互不消费**——这是模块隔离铁律的直接副作用。
2. t_ai_suggestion 仅有 `waste_type` + `element_ids`（api.ts:1538-1564 无 waste/finding 关联字段）。
3. 落到 t_improvement 后，`ai_suggestion_id` 三义混用（suggestion_id / issue_id / source_ref，断链④），`settle` 路径还写 `element_ids:''` 空串（ai-waste.service.ts:1179）。
4. 弱关联仅可推导：同 bol_version + waste_type 枚举匹配 + element_ids 交集。

**「缺 5W2H」分两层定性**：②浪费识别页原有 5W2H 提问依赖 findings 派生，批次 failed 时会整块隐藏；阶段二（T45）已改为以问题卡片为主、逐项显示 5W2H，缺项标“待补充”，失败时自动保留同任务/来源线的历史结果。③AI 建议页则是后端 prompt.ts FIVE_W2H（:36-38）与输出 `five_w` 字段（:84-87）**已存在且已生成**、AiSuggestionsPage 前端不展示（R1.6 仅 flag 不剔除）——属后续页面呈现工作。「没生成措施清单」同理：措施按 T41 设计统一在③/④（闭环页含「＋人工措施」），②只提供问题和证据并引导到③/④，不在本页生成措施。

---

## 3. 目标态设计：唯一闭环

```
分析(①事实层) → 问题识别(②唯一问题清单) → 建议生成(③唯一措施清单) 
→ 措施采纳/决策(④Case·唯一决策载体) → 实施跟踪(顶栏·唯一执行层) → 效果验证(⑤唯一对比层)
```

### 3.1 每页唯一职责与重复区块处置

| 页面 | 唯一职责（只做一件事） | 应删除/合并/迁移的区块 |
|---|---|---|
| ① AnalysisPage | **事实层**：CT/VA 饼图/山积图/逐要素明细表/异常要素/双手图/瓶颈榜/对象敏感批量确认 | **已落地（T37/T38）**：规则浪费改摘要 chips+去②链接（实码 AnalysisPage.tsx:213-230）；改善任务表移出改只读计数+去改善闭环；「生成规则候选/采纳」移除、入口统一改善闭环。**仅剩收尾**：跨步直跳链接进一步收敛为「第 N 步」顺序导航（T37 框架已建，低优先级）。页面继续保持 `#/ST/作业内容/分类` 四列事实视图，不增加动素替代表格 |
| ② AiWastePage | **问题层**：批次状态 / 以问题卡片为主的清单（关联浪费点与规则证据）/逐条 5W2H 提问与字段；不展示动素增值表、不产措施 | 已按用户裁决删除重复动素增值表，不迁移至①；保留 5W2H 对要素性质的提问分流、规则浪费基线和失败批次重试/历史结果 |
| ③ AiSuggestionsPage | **建议层**：唯一措施清单（卡片=措施）/展示后端 five_w（只读）/溯源展示（waste_type chip + 涉及要素 + 版本） | 补 five_w 折叠区块（后端字段已有）；R1-R8 否决码抽公共 constants（与④共享）；批次轮询组件与②同构→抽公共 BatchStatus 组件 |
| ④ CasesPage | **决策层（唯一决策载体）**：三条生产者线 promote/from-rule 汇入→5W1H 补全→review(accepted)→verify 收口 | 5W1H 补全唯一放这里（草稿来自 promote 的 LLM five_w）；actuals 中的 owner/due/actual_measure 编辑迁顶栏（见 3.3）；保留 after_ct/effect_gap 的 verify |
| 顶栏 ImprovementsPage | **执行层**：review accepted 之后的任务执行（owner/due/actual_measure 唯一编辑入口、状态推进到已完成） | 删建议书 before_ct→after_ct 展示(L345-349)→只读 verify 回填值；空态文案改为引导「去④改善闭环完成 review」 |
| ⑤ ComparePage | **对比层（只读）**：版本间 ΔCT/配对/收益 | 「已被建议覆盖」标注保持读 t_improvement.element_ids（P1 可同时纳入 case 来源计数，零 DDL） |

### 3.2 三条生产者线收敛（不违反模块隔离铁律）

- **不变**：ai-waste 与 ai-suggest 路由/页面/接口/表保持独立，零互相 import。
- **收敛点**：`improvement-cases` 已是唯一合法的跨线消费者（现有代码即如此，import 三模块经 promote/from-rule），保持并**强化为唯一 UI 决策入口**：ai-suggest.adopt、suggestions.adoptCandidates、ai-waste issue 的前端按钮统一改为「转入改善闭环」→ 调 cases 的 promote/createFromRule（端点已存在，零 DDL）。
- **兼容**：三个旧 adopt/settle API 保留为兼容/脚本通道不删（避免破坏既有调用），但前端 UI 不再暴露直写路径；ai-waste.settle 端点前端本就无 UI，标记 deprecated。
- **关联（AI建议↔浪费）**：
  - **P0 零 DDL 软关联**：AiSuggestionsPage 卡片用自身 `waste_type + element_ids + bol_version` 生成跳②链接（前端 URL 参数过滤），②页列表支持按 waste_type 过滤锚定。**不新增字段、不跨模块 import、不跨表 join**。
  - **P2 硬关联（须用户书面确认的不可逆 DDL）**：t_ai_suggestion 加 `waste_finding_id` 列，ai-suggest 生成时按 waste_type+element_ids 交集匹配回填。**不建议默认做**：ai-suggest 输入本就不含 ai-waste 产出，硬关联需要 ai-suggest 读 ai-waste 数据，触碰模块边界，须用户拍板是否放宽。

### 3.3 两套闭环分层（消除 owner/due/actual_measure 双写）

- **决策态**（出生→review accepted→verify）唯一归 CasesPage；**执行态**（accepted 之后）唯一归 ImprovementsPage。
- 字段归属切分：`owner/due/actual_measure` 唯一编辑入口 = ImprovementsPage（删 CasesPage 对应编辑 UI，`updateActuals` 中这三个字段的后端校验保留但前端不再提供入口）；`after_ct/effect_gap/ratio` 唯一入口 = CasesPage.verify（删 ImprovementsPage 建议书 before/after_ct 展示中的可编辑语义，改只读）。
- **效果验证两套口径收敛**（断链⑤）：verify 的 after_ct 支持从「复测版本 compareVersions ΔCT」一键预填（后端复用 compare 逻辑，前端展示来源标记），用户回填为兜底——统一以 verify 结果为「任务效果」权威值，ComparePage 保持「版本间结构对比」职责。此为**口径变更，须用户确认**。

### 3.4 5W 分析统一

- **5W2H 提问（发现问题）**：唯一放 ② AiWastePage 现有表（疑点/STEP/要素性质/提问/核心问题/结论），定位为「提问分析」，**不产措施**（保持 L273 设计）。
- **5W1H 补全（决策记录）**：唯一放 ④ CasesPage 编辑（what/why/how≥8 字 + ECRS），草稿来源 = promote 时 LLM five_w 完整则用否则草稿（现有逻辑）。
- **③ AiSuggestionsPage**：只读展示后端已生成的 five_w 字段（引用不编辑），与 ①② 各自职责不重复。

### 3.5 与 2026-11-24 当日改造（T37/T38/T41）的差异与冲突

本报告初稿的部分建议与当日已落地改造（handoff/02-任务看板.md T37/T38/T41 + 实码复核）重叠或方向相反，逐条如实标注，**不得当作全新增工作**：

| 本报告原建议 | 当日改造状态 | 关系判定 |
|---|---|---|
| 删①规则浪费 tag → 摘要 chips + 去②链接 | T38 已实现（实码 AnalysisPage.tsx:213-230：聚合 chips +「去浪费识别深化」） | **已落地，无需再做** |
| 删①改善任务只读摘要 → 计数+链接 | T38 已实现（任务表移出分析页、只读计数+去改善闭环、建议书迁改善任务页） | **已落地** |
| 删①「生成规则候选/采纳」、跳 cases 收敛 | T37 已实现（规则候选入口统一改善闭环 from-rule；各页头「第 N 步/5」+ 产出/下一步；ContextPanel 工作流高亮） | **已落地**；仅剩跨步直跳收敛为顺序导航的收尾（低优先级） |
| ①要素明细加「动素类别/时间占比」列 | T38 反向：动作要素明细**纯化为事实列（#/ST/作业内容/分类 4 列）**，浪费标注与改善方向下沉②④ | **方向冲突，待用户裁决**（见 §7） |
| 删②动素增值分析（L566-596）且不迁移到① | T41 曾新增该表；用户随后明确裁决删除浪费识别页重复表格，分析结果页仍保持 T38 的 4 列事实视图 | **已确认并落实方向**：只删除②动素表；5W2H 逐问题展示，不在①增加替代表格 |
| ②措施去向引导 | T45 在问题卡片后保留去④改善闭环和③AI建议入口，措施清单仍归③/④ | **已落实**：②只识别问题与证据，不生成措施清单 |
| adopt UI 收敛（三线统一 promote/from-rule） | T37 已收敛规则线；T35/T41 已建 promote/from-rule/＋人工措施 | **部分已完成**：剩余 = ③AiSuggestionsPage 的 adopt 按钮、②issue 处理入口收敛为「转入改善闭环」 |
| ③补 five_w 展示 + 溯源 chip；对象敏感批量确认 | 当日未涉及这两项（T38 落地对象敏感卡片、T39/T40 规则侧 RV3.65→RV3.66 折返后由卡片承担核实） | **仍有效（P0）**：卡片已存在，缺批量通道；five_w 数据在 VO、缺渲染 |

**用户裁决（2026-11-24）**：删除浪费识别页的动素增值表，不迁移到分析结果页。分析结果页继续保持 T38 的 `#/ST/作业内容/分类` 四列事实视图；浪费识别页仍通过现有要素性质数据驱动 5W2H 提问，但不再重复展示全量动素表。按此裁决实施问题卡片与逐条 5W2H，不改变 VA/RNVA/NVA 判定口径。

---

## 4. 针对四个现象的具体优化项

### (a) 17 条对象敏感确认减负

| 手段 | 改法 | 分类 |
|---|---|---|
| 批量确认 | AnalysisPage 对象敏感卡片（L303 区块）：按动作类别分组（复用 THERBLIG_GROUP）+ 全选 + 「批量确认」，新增后端 `POST /elements/va-confirm-batch`（循环复用现有 va-confirm 逻辑，逐条写确认记录，**保持人工确认痕迹，非自动落库**） | 可直接修（新接口非 DDL） |
| 已确认默认折叠 | 卡片默认折叠已确认项，只展示待确认；「17」改显待确认数 | 可直接修 |
| 规则兜底展示 | 卡片顶部说明「RV3.66：8 类动作默认判定保留为 VA，仅提示复核」，提供「接受全部默认判定」一键（等价批量确认，仍逐条落确认记录） | 可直接修 |
| 词表置信度分层 | OBJECT_SENSITIVE 词表二分：高置信（按/压/推/拉/插/拔）与低置信（拿取/放置）不同阈值/不同排序 | **口径变更，须用户确认** |
| 独立确认字段 | 替代 desc 文本标记（断链⑥根治） | **不可逆 DDL，须用户书面确认**，不建议 P0/P1 做 |

### (b) failed 体验修复（四层，按最小成本优先级）

1. **展示层（P0，T45 已落地）**：失败原因映射为中文说明，保留可展开技术详情；失败批次历史可查看原始 error；最新批次失败时自动读取同任务/来源线的全部历史结果，并明确显示「重试失败批次」（后端复用机制不变）。
2. **后端错误规范化（P0，已实现）**：LLM 网关将 AbortError 映射为明确的中文超时消息；逐次调用通过 `t_ai_usage_event.error_code=TIMEOUT` 记录原因，批次只写现有 `error` 字段，不新增列或改 DDL。
3. **LLM 输出预算（P0，已实现）**：86 个要素的失败调用均返回 HTTP 200、`completion_tokens=4000`，与原代码 max_tokens 上限一致。浪费识别现按要素数动态给出最高 12000 tokens，并在 `finish_reason=length` 时增额重试一次（最高 16000）；不再把模型输出片段写入错误消息。
4. **超时配置（P0，已实现）**：浪费识别专用 `AI_WASTE_TIMEOUT_MS` 默认 180000ms，以容纳较长结构化输出；其他 AI 功能继续使用全局 30s 设置。若 180s 后仍超时，再结合模型吞吐评估批次切分（P1）。

### (c) 动素增值表去重（用户已裁决）

用户确认删除②浪费识别页的动素增值分析表，且不迁移到①；分析结果页继续保持 T38 的四列事实视图。②页面以问题卡片为主视图，逐条显示问题、关联浪费点/规则证据和 5W2H；要素性质只用于生成对应提问，不再渲染另一张全量动素表。该呈现变更不修改任何 VA/RNVA/NVA 判定或数字口径。

依据与详细对比见 §3.5。

### (d) AI 建议页 5W2H 与措施清单呈现、浪费溯源

- **5W2H**：AiSuggestionsPage 卡片内加折叠区块展示后端 `five_w` 字段（数据已在 VO，纯前端补渲染）。
- **措施清单**：建议卡片即措施清单（method/measure/est_save_s/tier/risk_flags），页面顶部加说明条「措施由 ②识别出的问题与规则浪费驱动生成」+「去②查看问题清单」链接。
- **溯源展示**：卡片加「来源浪费：{waste_type} · 涉及要素 {element_ids} · 版本 {bol_version}」chip，chip 点击跳 `#/ai-waste/:id?waste_type=...&element=...`，②页列表支持 URL 过滤参数（P0 软关联，零 DDL）。
- **② 补措施引导（已落实入口）**：问题卡片之后提供「措施清单与审核去④改善闭环」和「查看③AI 建议」入口。措施本就在③/④，②只识别问题与证据，不生成措施清单。

---

## 5. 断链修复清单

| # | 断链 | 位置 | 处理建议 | 定性 |
|---|---|---|---|---|
| ① | 规则候选不落库、adopt 无溯源 ID、Date.now() 重复采纳生成重复行 | suggestions.service.ts:106 `const batch=Date.now()` | E15：imp_id/批次用确定性 hash（`rule:{station}:{bol_version}:{waste}:{seq}` 的 sha1 前 16 位）；并在 adoptCandidates 写 `t_improvement.source_ref`（列已存在，零 DDL）承载溯源 | **可直接修**（E15 本就是已知待办）；候选落库需新表→**不可逆 DDL 须确认** |
| ② | issue.finding_id 恒 null | ai-waste.service.ts:418-426 生成时不回填 | 生成路径按同批次 finding 的 element/waste 匹配回填（列已存在）；**历史存量**回填需数据脚本→**须确认** | **可直接修**（新数据）；存量须确认 |
| ③ | settle 写 element_ids:'' | ai-waste.service.ts:1179 | settle 时经 issue→finding 回填 element_ids；**但 settle 前端已无 UI**，建议直接将端点标记 deprecated（CasesPage promote 已取代），新数据不再产生 | **可直接修**或直接废弃 |
| ④ | t_improvement.ai_suggestion_id 三义混用 | suggestions/ai-suggest/ai-waste/cases 四入口 | 语义约定统一：`ai_suggestion_id`=上游生产者 ID，`source` 取值扩展为 `rule/ai_suggest/ai_waste/case/manual`（列已存在零 DDL）；**存量数据清洗与 source 值变更**→**口径变更须用户确认** | 新代码可直接修；存量须确认 |
| ⑤ | verify after_ct 与 compare ΔCT 两套效果验证并行 | cases.verify(:718-751) vs compare.service(:125-308) | verify 支持从复测版本 ΔCT 预填（复用 compareVersions，标记来源）；统一以 verify 为权威 | **口径变更须用户确认** |
| ⑥ | 对象敏感确认状态靠 desc 文本标记 | elements.service.ts:350/367 | 短期沿用（机制能跑）；根治需独立字段 | **不可逆 DDL 须用户书面确认** |
| E15 | 确定性 hash 替代 Date.now() | suggestions:106、ai-waste settle `IMP-{station}-{Date.now()}-AIW`、ai-suggest `IMP-{station}-{Date.now()}-AI` | 三处统一改确定性 ID（cases.review 的 `IMP-{uuid32}` 已是好范式）；注意 uuid 需由确定性输入派生否则重采纳仍重复 | **可直接修** |
| P0-1 | 浪费 pct 用观测 dur_s（engine.ts:95-96,117-119）、CT 分母用 Σstd_time（:190）口径分裂，6 条阈值漏报 | app/api/src/modules/analysis/engine.ts | 统一为 std_time 口径（或观测口径二选一） | **口径变更须用户确认**（修复会改变阈值命中数，影响既有判读） |

---

## 6. 落地路线（P0/P1/P2，优先零 DDL、零新表、复用现有端点）

### P0：Bug 与体验修复（零 DDL、零口径变更，可立即做）

| 项 | 文件/端点 | 验收判据 |
|---|---|---|
| failed 文案映射 + 历史失败折叠 | AiWastePage.tsx:412-415；ai-waste.service.ts:317-322（error_code） | 人为断网/短超时重试后，首屏不再出现英文 "This operation was aborted"；批次历史可查原始 error |
| issue.finding_id 回填（新数据） | ai-waste.service.ts:418-426 | 新生成批次 issue.finding_id 非空且指向同批次 finding |
| settle element_ids 回填 / 标记 deprecated | ai-waste.service.ts:1179 + api.ts aiWaste.settle 注释 | 新 settle 数据 element_ids 非空；或 UI/文档标注 deprecated |
| E15 确定性 ID | suggestions.service.ts:106、ai-waste.service.ts（IMP-…-AIW）、ai-suggest.service.ts（IMP-…-AI） | 同一候选/建议重复采纳不产生重复 t_improvement 行（幂等） |
| AiSuggestionsPage 补 five_w 展示 + 溯源 chip + 跳②链接 | AiSuggestionsPage.tsx 卡片区、AiWastePage.tsx 列表 URL 过滤 | 建议卡片可见 5W2H；waste_type chip 点击跳②并过滤命中 |
| ② 5W2H 表补措施引导（对齐 T41：目标=去④改善闭环，顺路提示③） | AiWastePage.tsx:598-626 底部 | 从②可一键到④建措施/到③生成候选 |
| 对象敏感批量确认 + 默认折叠已确认 | AnalysisPage.tsx:303；新 POST /elements/va-confirm-batch | 批量确认后逐条落确认记录（desc 标记不变）；待确认数下降 |
| Breadcrumb 补 cases 标签 | Breadcrumb.tsx:19-37 | 工位面包屑含五步页签 |
| 门禁 | `npm run test:css-classes`（前端改 UI 后必跑）+ typecheck/build + 既有单测 | 全绿；QA No-Go 状态不冒充已解禁 |

### P1：结构去重 + 闭环收敛（仍零 DDL）

| 项 | 文件/区块 | 依赖 |
|---|---|---|
| ~~动素表归属 / 是否迁入分析结果页~~ | **已裁决**：删除②重复动素增值表，不迁移到①；分析结果仍为 T38 的四列事实视图 | 已确认 |
| ~~删① 规则浪费 tag/改善任务摘要/跳 cases~~ | **已落地（T37/T38，实码 AnalysisPage.tsx:213-230 为聚合 chips）**，仅剩跨步直跳收敛为顺序导航的收尾 | 无 |
| adopt UI 收敛为「转入改善闭环」（**规则线 T37 已收敛**；剩 ③adopt 按钮、② issue 处理入口 → promote） | AiSuggestionsPage.tsx:203-225、AiWastePage issue 处理 | cases 现有端点（零后端改动或小改） |
| owner/due/actual_measure 唯一归顶栏：删④ 对应编辑 UI；⑤ ImprovementsPage 建议书改只读 verify 值 | CasesPage.tsx actuals 区、ImprovementsPage.tsx:345-349 | 上一项（accepted 后唯一执行层） |
| R1-R8 抽公共 constants；批次状态条/轮询抽公共组件 | AiSuggestionsPage.tsx:505-515、CasesPage.tsx:25-34、两页轮询 | 无 |
| 规则 adopt 写 source_ref | suggestions.service.ts adoptCandidates | E15 完成 |
| 门禁 | `npm run test:css-classes` + typecheck/build + 单测 + 手工回归 5 页签闭环 | |

### P2：须用户确认后才做

- P0-1 口径统一（engine.ts:95-96,117-119,190）→ 阈值命中数变化须重跑 0c 真值标注评估。
- 断链④存量清洗（source 语义扩展）、断链②存量回填脚本。
- 断链⑤ verify 从 compare ΔCT 预填（口径权威统一）。
- t_ai_suggestion.waste_finding_id 硬关联列、对象敏感独立确认字段、规则候选落库新表——**均不可逆 DDL，逐项书面确认，且受 35 张表白名单约束（新增表须用户同意）**。
- 全局 AI_TIMEOUT_MS 保持不变；AI_WASTE_TIMEOUT_MS 是浪费识别专用配置，生产环境若需覆写默认 180000ms，须运维确认。

### 依赖关系

```
P0(failed文案/five_w展示/批量确认/E15/finding_id回填) ── 无相互依赖，可并行
P1(adopt收敛) ← 无硬依赖，但建议在 E15 后（避免收敛后仍产重复行）
P1(执行层切分) ← adopt收敛（先有唯一决策门，再切执行层）
P2 ← 全部逐项用户确认
```

---

## 7. 待用户确认事项（不替用户决定）

1. **口径类**：P0-1 浪费 pct/CT 分母口径统一（影响 6 条阈值漏报与既有判读）；对象敏感词表置信度分层；verify vs compare 效果验证以谁为权威。
2. **页面合并/迁移类**：adopt UI 收敛到④（旧 API 保留兼容；规则线 T37 已收敛，剩 ③/② 两线）；owner/due/actual_measure 唯一归顶栏、after_ct 唯一归④verify——是否接受此职责切分。动素增值表去重已裁决：删除②表且不迁移至①，分析结果保持四列事实视图。
3. **表结构类（不可逆，逐项书面确认）**：t_ai_suggestion 加 waste_finding_id；对象敏感确认独立字段；规则候选落库新表（新增表受 CLAUDE.md 35 张白名单约束）。
4. **模块边界类**：ai-suggest 与 ai-waste 是否放宽为「建议生成可消费 AI 浪费 findings」（触碰模块隔离铁律）；或维持 P0 软关联（前端跳转过滤）方案。
5. **存量数据类**：断链②历史回填脚本、断链④ source 语义存量清洗（写操作，须逐项确认）。
6. **运维类**：按模型吞吐配置 AI_WASTE_TIMEOUT_MS（默认 180000ms）；浪费识别单次输出预算最高 16000 tokens；若长输入仍频繁触及上限或超时，再确认 ai-waste 单批要素数上限与自动分批。
7. **流程类**：QA No-Go（0c 真值标注未完成）下，本方案 P0/P1 交付如何与门禁解禁顺序衔接——建议 P0 可先行（不触碰判定口径），P1 结构项在门禁复核后合入。

---

## 附：一句话总结

链路乱的本质不是缺功能，而是**「新闭环（Case）已建好但旧通道（4 个直写入口、两套效果验证、三处 5W、双份浪费/要素渲染）没拆」**。先做 P0 的零 DDL 修复与呈现补齐（failed 文案、five_w 展示、批量确认、软关联跳转），再以 P1 把决策收敛到 CasesPage、执行收敛到 ImprovementsPage、事实收敛到 AnalysisPage，最后由用户拍板口径与 DDL 类根治项——即可得到一条「分析 → 问题 → 建议 → 采纳 → 跟踪 → 验证」的不绕闭环。
