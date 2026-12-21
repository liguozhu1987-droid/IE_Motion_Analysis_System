# 待办与优先级（todo）

> 滚动维护。每条带推荐项与判定口径（SKILL.md §四）。基线：2026-11-18 全面评审收口。
> **总闸门：QA 裁决 No-Go**，以下 P0-上线 六项未闭环前不进「可上线」状态。

## 一、P0-上线（QA 解禁路径，按顺序；每项须给命令 + 实际通过数/失败数）

> **起跑前置 0a → 0b → 0c（QA 附录 E/H 终裁，先于下表 ①…⑥）**：
> **0a** 落地门禁执行器 `scripts/gates/`（现无文件，两个 `package.json` 亦无 gate/eval 脚本）→
> **0b** `git add -A` 全量提交打 tag → **0c** 产出**可对比上一版**的 `eval-ai-segment.cjs` 首次基线。
> 0a 是 P0-0 与 P0-4 的**共同硬前置**；链条终裁 `0a → 0b → 0c → P0-0 → P0-4 → 决策 B 发卡`。
> **0b 三项可判死判据见下表第 1 行，禁止按文件数核对**（未提交数是成文时点快照，会随新增文件变化）。
>
> **状态更新 2026-11-19**：**0a ✅ / 0b ✅ / 0c ⛔**（详见 `.workbuddy/memory/MEMORY.md` 当前状态段、
> `AGENT必读.md` #110）。0a＝`scripts/gates/` 5 文件 + 三处 `package.json` 脚本已落地、阻断门 7/7 PASS；
> 0b＝基线提交 `0a72733` + tag `baseline-2026-11-19`、`git status` 为空、strict 3/3。
> **当前唯一卡点是 0c 的人工真值标注**：`candidates.json` 20 条已导出，`ground-truth.json` 的
> `segments` 为空 → `npm run test:eval` 返回 **SKIPPED(78)**，不得冒充 PASS；标注 ≥20 段后方可首次基线。
> **2026-11-20 进展**：标注器就绪 `app/web/tools/label-ai-segment.html`（离线单文件、不加载候选、
> 帧精确切分/6 类赋值/导出契约校验），自检 `node app/web/test-labeler.cjs` = **21/0**；
> **卡点性质不变——仍须人工独立观看视频标注，工具不代标**。
> 下列 ①…⑥ 中「补齐版本历史 / 门禁基线」已随 0b 完成，勿重复执行。
>
> **2026-11-18 状态**：**0a ✅ 已完成**——`npm run test:gate` 可跑，阻断门 7/7 通过
> （报告 `deliverables/gates/gate-report-20261119-070834.md`）；`test:eval` 已接线。
> **0b ✅ 已完成**（2026-11-19，基线提交 `0a72733` + tag `baseline-2026-11-19`；strict 3/3，tag 含 gates 5/5）。
> **0c ⛔ 待人工真值**（真实候选已导出 20 条：`deliverables/ai-segment/eval/candidates.json`，
> 视频 `sample60.mp4`、`motion`、默认 ROI；`ground-truth.json` 模板已生成但 `segments` 为空，
> 门禁明确 SKIPPED 退出码 78，不得冒充 PASS）。

| # | 事项 | 推荐项 | 完成判据 |
|---|---|---|---|
| 1 | **补齐版本历史**（0b） | 立即做一次**基线提交**（`git add -A` 全量，不改动任何代码）+ 打 tag；随后按模块分批提交 | **可判死三项**：`git status --porcelain` **为空** ＋ 已打 tag ＋ tag 指向的 commit 含 `scripts/gates/` **全部文件**（执行器与基线同批提交、不得分两批）；**禁止按文件数核对** |
| 2 | **门禁基线** | 提交后先跑一次现有门禁基线并留档（无基线则「改坏了」无法判定） | 产出 `deliverables/` 基线报告，含实际输出 |
| 3 | **评测资产进单命令回归门** | `app/web/tools/eval-ai-segment.cjs` 绑定 `test:isolated`；路径统一为 `app/web/...` 全路径 | 单命令可跑并输出 PASS/FAIL + `文件:行`；契约与快照一致 |
| 4 | **断言腐蚀收口 + G12 检查** | 4 个长期未提交测试文件先明确归属；`test-ai-segment` B2/B10 过期断言更新须说明「原期望为何错」并给 Spec 依据；补 G12 孤儿能力检查 | 放宽期望有依据；新增能力有真实消费者 |
| 5 | **11 套 UI 串行回归** | 串行跑完（禁并行），前置 `t_ai_llm_profile.enabled=0`、跑完置回 1 | 输出 11 套逐套通过/失败数 |
| 6 | **真机换工况 + 双库 + 多实例 + critical 依赖** | 三类素材（换工位/光照突变/机位漂移）对照；MSSQL 与 sqlite 各跑一次；2 实例验证进程内状态；critical 清零并接 CI 快门 | 每项有实测记录；`test:deps` api critical=0 |

> **2026-11-18 状态**：第 2 行（门禁基线）**✅ 已产出**（`npm run test:gate` = PASS，
> 阻断 7/7；报告 `deliverables/gates/gate-report-20261119-070834.md`）；
> 第 3 行（评测资产进单命令门）**✅ 机制已接线**（`npm run test:eval`），
> 但 **0c 真实基线仍 ⛔**（需人工真值与真实候选导出，当前门禁 SKIPPED 退出码 78）；
> 第 1 行（版本历史）**✅ 2026-11-19 基线提交 + tag `baseline-2026-11-19`**；
> 第 4–6 行未动。

## 二、P0-能力（复用现有地基的双向门薄层，全部可回滚、零/近零 DDL）

> **编号以 QA 附录 B（2026-11-18）为唯一口径**：团队曾出现两份冲突编号，旧引用（P0-2/P0-3/P0-4/P1-7/P1-8）**全部作废**。
> 共同前提：**先判「能否复用现有字段/模块」，不新建大模块**。

| # | 事项 | 复用地基 / 判定阈值（QA B3） | 串行/污染 |
|---|---|---|---|
| **P0-0** | **基线落库**：导出/规则加载可回答「对应哪个 commit、哪版 waste_triggers」，RV 版本号与 commit 绑定 | `analysis.service.ts` 响应已带 `rule_versions` RV 快照，不新建快照机制 | 只读·**必须串行**（与提交同批） |
| **P0-1** | **时间口径统一（实码确认的 P0 数值缺陷，非呈现缺口）**：`engine.ts:95-96/117-119` 浪费 pct 分子 `dur_s`、`:190` CT 分母 `std_time` | 判合格 = 任一要素 OT/NT/ST 可复算且 `ST=OT×rating×(1+allowance)`；**浪费 pct 与 CT 同口径**；分析页 = 6-sheet。修复按「先写会红的测试→红→修→绿→保留」并沉淀 `tests/regression/`（只增不删） | 复位 rating/allowance·可并行·污染测试库需清理 |
| **P0-2** | **可审计字段透出 + 源帧锚点**（QA 附录 D 补强） | `va_reason+rule_id` 可展开；`human/low/pending` 可筛选；**三帧由 `start_ms`+`dur_s` 经 `metadata.mediaTime` 换算，实体无 `end_ms`，`frames` 是派生视频总帧数不得当终点**；**判合格＝0 帧偏差**（1 帧容差恰等于 33.3ms 缺陷幅度，会绿灯放过错误），凡以 `currentTime` 为基准或出现 33.3ms 领先一律 FAIL；换算断言覆盖 dur_s=0/超长/非整数帧/缺帧标 `[MISSING]`；**仅点击触发、禁止列表自动批量抽帧**（须落静态扫描断言）；浏览器端离屏 video+canvas 3 次 seek/行，server 视频走私有读签名 URL + 范围请求，**不新建抽帧服务**；撤销「50+ 并发逐帧 seek 服务端 CPU 压测」。虽不耗服务端 CPU，3 次 seek × 行数在弱网/工控机仍有 INP 风险 → **现场 INP 仍须测**；签名 URL 须验过期与越权（E09/E23） | 不改数据·可并行 |
| **P0-3** | **TIMWOODS 八类对齐 + 帕累托**（**硬前置：P0-1 已修**，否则基线本身是错的） | 每条触发器有归属或显式「未归类」；**`basis=建议` 单列、不并入收益排序**；DB 与文件双源汇总一致；RV 与 commit 绑定；note 与 triggers 数量一致（现写「6 类」实为 7 类） | 不改数据·**必须串行**（双源切换） |
| **P0-4** | **评测基线进回归门** | 改规则集/切分算法前后各跑 `app/web/tools/eval-ai-segment.cjs`，产出可对比上一版的记录（查全/查准/覆盖率/边界误差中位与 P90/±0.5·1·2s 命中率/类型准确率）；文档路径唯一权威（`app/web/tools`、`app/web/docs`，根下无副本） | 留档不删·**必须串行** |

> **采纳幂等 = P1-2（门禁归属 E15）**，见下表；旧「P0-4 独立回归项」编号作废。

**QA 加严 2 条**：① `P1-4` 的 ±x% 必须来自已存档校准实测（如 #90 对照），**不得写死或凭空生成**（等同伪造精度）；且只出现在**评测/校准报告**，不进分析页与 6-sheet 导出。
② P0-3 双源测试与 P0-0 绑定：DB 优先 / 文件兜底两路径都要测，任一路径 RV 都须能回答「哪个 commit、哪版 waste_triggers」；做不到即 P0-0 不通过。`basis=建议` 单列按资损/口径类判 P0，不得只当文案项。

> 改善闭环两条接线（浪费触发器→自动建项、`after_ct` 由复测回填）归入 P0-2 的「可审计闭环」范围，
> 复用 `improvement.entity.ts` 已有的 status/`before_ct`/`after_ct`/`source`/`ai_suggestion_id`，不新建外键。

## 三、P1（可推广）

| # | 事项 | 推荐项 |
|---|---|---|
| P1-1 | TIMWOODS 八类归因对齐 | 规则集加字段 + `publish` 升 rv（零 DDL）；同步更正 `waste_triggers.json` note 自称「6 类」的文案（R14） |
| P1-2 | 候选置信度持久化与复核排序 | 先做「候选表按 conf 排序」零 DDL 版；是否落库走决策门 |
| P1-3 | 界面层「基于 N 个周期」标注 | 只标 N、不给 ±x% 答案（「给提示不给答案」）；内部评测层精度声明归决策 B |
| P1-4 | SOP 正向导出（已确认要素 → 作业指导书） | **缓、范围待确认**：`ai-segment/sop.ts` 现为反向对齐能力；工具是否延伸到产出文档需用户确认。培训视频自动生成**砍** |
| P1-5 | OT/NT/ST 三段显式标注 | 仅展示层，不改 `std_time` 口径；让已有 ST 链可审计 |
| P1-6 | 点数字跳源帧 / 山积图只读 what-if 沙盘 | 前端派生，先做只读沙盘；落库按钮待确认 |
| P1-7 | MSIA 风格登录页 UI 改造 | ✅ **已完成 2026-11-19**：按交底书重做认证层视觉（本地背景图 + 深蓝蒙层 + 玻璃卡片 + 蓝青渐变按钮）；认证逻辑/双轨开关不变；交接 `deliverables/login-ui-msia/`；改 UI 后 typecheck/CSS 门禁均 0 失败 |

## 四、P2 / 缓 / 砍（按产品哲学过滤）

- **砍**：管理向驾驶舱排名/考核/分层报表、审批追踪、通知、SMED、OEE 六大损失、逐帧 REBA/RULA/NIOSH、培训视频生成、Tauri 桌面壳、多版本大而全对比。
- **缓**：断点续传/tus、统一身份认证（组织准入门，非 IE 价值）、IIS/ARR 与内网证书（外部 IT 依赖）、告警 SMTP。
- **backlog**：派生孤儿级联清理、留档自动清理策略、限流换 Redis。SEA v1.0.1 初始化向导会按部署卷实测余量设置 `VIDEO_DERIVED_MAX_GB`；仍须在目标服务器验收磁盘与实际保留策略。源视频容量/低盘上传保护按用户确认的 5GB/5GB 实现（T90）。

## 五、三道单向门（已隔离，不排期、不冒充待开发项）

| 门 | 决策 | 推荐项 | 状态 |
|---|---|---|---|
| **A** | 全 B（双手）要素是否拆左右手 | **A1 维持现状**，分析页标注「双手要素未拆手，双手图仅供参考」 | ✅ 已确认 **A1**（2026-11-19） |
| **B** | 是否引入可复现样本精度统计量（n/标准差/置信区间） | **B2 分层**：界面只标 N；内部评测层落统计量并声明 ±x% 与「样本不足判不可靠」 | ✅ 已确认 **B2**（2026-11-19）；硬前置 P0-0 + P0-4 |
| **C** | PMTS 预定时间标准是否进入产品边界 | **C1 明确不做**，写进产品边界文档，ST 锁定「实测×评比×宽放」 | 待用户拍板（已解释 PMTS；推荐 C1 不做） |

> 三门的代价矩阵见评审报告 §决策卡。未验证前不排期；做错要重做整个分析体系。
> **发卡裁决（PM + QA 一致，2026-11-18）**：当前**只发决策 A 卡**；决策 B 暂缓至
> **0a 门禁执行器落地 → 0b 提交打 tag → 0c 首次基线 + P0-4** 完成后再发；
> 决策 C 按产品哲学三铁律**直接记录「不做」**，不占卡片。发卡不等于解禁，No-Go 不因发卡改变。
> **2026-11-19 用户确认**：A=A1；B=B2（仍以 P0-0/P0-4 为硬前置）；D=修订 `SKILL.md`，旧跨项目模板已清空并按本项目重写；C 待拍板。

## 六、封版附录 F 合入（终版判据，覆盖前文对应行）

- **F1 人工改判留痕措辞纠正**：不是「留痕缺」——`validation.ts:102-106` V1 已强制五段标记
  `[VA改判|原|新|理由|人|日期]`，前后值确实在 `desc` 里；真问题是**未解析的格式化字符串**：
  `engine.ts:46-48` 只 `MARK_RE.test()` 给 `va_confidence='human'`/`rule_id=null`，不可查询、不进
  `t_audit_log`（表已在 `migrate.ts:152`，零 DDL）。判据＝「**格式化标记存在 ≠ 已解析 / 已结构化 / 已进审计表**」；
  P0-2 判据改为「解析后前值/后值/操作人/时间可查询 + 导出与审计可回溯」，修法＝解析捕获组透出 + 写审计表。
  **QA 加严**：人工改判要素 `rule_id=null` 是设计如此（无规则可引），须分两类判——规则命中验 rule_id 可展开，
  人工改判验「五段解析结果 + human 标记」可展开；**不得把 rule_id=null 当缺陷**（会逼出错误修复）。
- **F2 P0-1 回归扩为表驱动**：六条 `ratioOf:'CT'` 阈值（WT02/06/08/10/11/18）各造「恰在边界」样例，
  修复后断言全命中、注入缺陷断言漏报；与「等比改 rating/allowance，所有 `wastes.pct` 不变」并列为两条杀手断言。
- **F3 契约变更**：`involved_s` 语义改「涉及 ST」属契约变更，按影响图所有消费方须回归；
  尤其「观测 X s」文案必须仍显示观测值（由 `involved_obs_s` 提供），否则出现「数值全绿、现场文案语义被静默改成 ST」。
  P0-3 增判据「帕累托排序与 `est_save_s` / 6-sheet 导出同口径」。修复须在 0a/0c 首次基线落地后才可动工。
- **F4 P0-3 双硬前置**：P0-1 已修 **+** `engine.ts:97-108,125-134` 补 `basis: trigger.basis`（全文件现无 basis 透传，
  否则「basis=建议 单列」不可实现）。QA 反作弊：测试/部署若「手工同时改 DB 与文件两处」判 **FAIL**。
  P0-4 补：`engine.ts:83` 注释「6 类」与 `waste_triggers.json` note「6类」**两处**订正为 7 类。
- **F5 范围读措辞收窄**：撤销的仅是「客户端解码不耗服务端 CPU」半条；**不撤销** server 视频范围读打
  IIS ARR + 本地 storage 随机 IO、逐帧 seek 依赖 all-intra 代理（`useVideoEngine.ts:3-6`）。
  范围读 IO 归部署容量维度、与 spike/soak 同批验 p95；非 all-intra 源视频须显式拒用或标「不可作时间基准」。
- **RV 验收口径冲突裁定（交付总监，按实码）**：QA F4 仍写「验 publish 后 DB 与文件 RV 一致」，
  但 PM 封版补注实读 `rules.service.ts:129` 证明 publish 只写 DB、磁盘 JSON 是只读兜底不回写，
  **DB=RV1.5 / 文件=RV1.4 属正常状态**，该断言会永远变红。→ **采用四点对齐**：
  publish 响应 `version`(含 `bumped`) == `getActive(code).version` == `analysis.service.ts:44`
  `rule_versions[code]` == `workbook.ts:101` 导出封面 RV；**文件 RV 不参与一致性断言**。
  QA F4 其余（改一处 JSON + publish 一次、禁止手工两处改）保留。
- **P0-0 精确化**：原「对应哪个 commit / 哪版 waste_triggers」→ 改为「对应哪个 commit +
  哪个 **DB rule_set version**」（磁盘 rv 不随发布变，不能当发布版本依据）。
- **P0-2 新增可审计缺口**：`rules.service.ts:32` 已有 `source:'db'|'file'`，但 `analysis.service.ts:44`
  只透 version 不透 source → DB 挂掉降级文件兜底时结论带旧 RV 却看不出是兜底。
  修法＝响应/导出补 `rule_sources`，`source='file'` 显式标注（零 DDL，不恢复「双源都要测」）。

## 七、AI 自动分解模块修补清单（2026-11-19 两版评审合并）

> 状态定义：🔲 未开始 / 🚧 进行中 / ✅ 已完成 / ⛔ 待决策或已否决。
> 事实基准：`business_rules.md` B1；风险登记：`risk_log.md` R08 / R19–R21；必读入口：`AGENT必读.md` §4.1。
> **本轮只做口径收口，未改生产代码、未跑测试、未提交。**

### P0 — 正确性与可辩护性

| ID | 事项 | 状态 | 验收判据 | 前置 / 风险 |
|---|---|---|---|---|
| **AIS-P0-1** | 人工独立标注 ≥20 段真值 → `npm run test:eval` 首次基线 | 🚧 工具就绪（2026-11-20），待人工标注 | 产出 `ground-truth.json` 非空 + 可对比上一版的查全/查准/边界误差；**SKIPPED(78) 不得冒充 PASS** | 唯一解禁卡点；真值不得参考候选反向生成。标注器 `app/web/tools/label-ai-segment.html`（不加载候选）+ 自检 `app/web/test-labeler.cjs` 21/0 |
| **AIS-P0-2** | 落库保留候选 `start_ms` + 真实 `video_id` | ✅ 完成（代码侧，2026-11-28；未部署） | 写入后要素可回指源帧；审计链可追溯；同手重叠整批拦截并保留草稿 | 本地零上传写 `video_id=NULL`，服务器视频用真实资产 ID；不放宽 V2。隔离 task-lifecycle 2/2、Web 定向测试 8/0；部署已授权但按用户决定暂停，等待发布范围审查 |
| **AIS-P0-3** | motion 分类阈值配置化（读规则集） | ✅ 完成（代码侧，2026-11-28；未部署） | 用户确认采用完整配置流程：7 项阈值纳入 `motion_standard` 配置页并随发布生效；分析时使用规则阈值并显示发布版/内置默认来源，配置缺失或读取失败显式回退 | 单一来源纪律；仅代码与隔离测试，未发布规则或执行生产数据库操作；阈值回归测试 12/0，Web typecheck/build/CSS 检查通过，本地模拟浏览器验证编辑/校验/取消流程 |
| **AIS-P0-4** | 机位漂移 / 光照突变护栏 | 🚧 进行中（临时护栏已实现，实拍验证待补） | 异常段显式提示「疑似机位变动，建议重拍/重标」，不继续输出误导候选 | 用户确认仅覆盖 motion 模式并允许先做临时实现；合成帧测试 7/0。换工位/光照/漂移真实素材暂无，阈值未经现场校准，不可据此发布 |

### P1 — 体验与工程效率

| ID | 事项 | 状态 | 验收判据 | 备注 |
|---|---|---|---|---|
| **AIS-P1-1** | 证据帧改 `mediaTime` + 帧吸附 | ✅ 完成（2026-12-13，本机实测，未部署） | PA40 本地视频连续 3 轮、每轮 9 个起止/中间点均为 0 帧偏差；单测 9/9、typecheck、build 通过 | R20；以呈现帧 `mediaTime` 确认实际帧，不假定固定 30fps；视频未上传 |
| **AIS-P1-2** | 接入已写好的 `AiBatchConfirm` | ✅ 完成（本机界面验收，2026-12-13；未执行写入） | 页面真实引用；确认弹窗展示版本影响、候选数量/跨度/手别/低置信提示；取消路径已验收 | R21；未点击确认写入，避免数据库/服务器状态变化 |
| **AIS-P1-3** | 服务器视频改分片上传 | ✅ 完成（代码侧与模拟验证，2026-12-13；未部署） | AI 分解页三条服务器上传路径复用 `chunkedUpload.ts`；>8 MiB 分片、≤8 MiB 保持直传 | R21；模拟 XHR 校验分片序号/总数、raw 元数据和进度；未实际上传服务器 |
| **AIS-P1-4** | hand 检测器复用分类 + 验证 `FLIP_HANDedness` | 🟡 代码与本机初测通过；左右手现场核验待补 | hand 不再恒「其他」；PA40 初测 4/4 分类复用，但远景无法确认真实左右手方向 | 自动测试、typecheck、build 通过；待清晰近景样本 |
| **AIS-P1-5** | 分析移入 Web Worker + 结果本地暂存 | 🔲 未开始 | 长视频分析 UI 不卡；误刷新可恢复（仅本机） | 候选现仅内存 |
| **AIS-P1-6** | 拆分 `AiSegmentPage.tsx`（1316 行） | 🔲 未开始 | 单文件 ≤300 行；拆分到 `ai-segment/` | 违反 Spec §10 |

### P2 — 需决策 / 建议不做

| ID | 事项 | 状态 | 结论 |
|---|---|---|---|
| **AIS-P2-1** | 双手动作拆左右两个要素 | ⛔ 不排期 | 决策 A1：维持现状，标注「双手图仅供参考」 |
| **AIS-P2-2** | 人脸匿名化 | ⛔ 待政策确认 | 视频进入厂内 storage，涉隐私政策，确认后再排期 |
| **AIS-P2-3** | 服务端推理 / 学习用户习惯 / 自动真值 | ✅ 已否决 | 违反「工具做薄」与「AI 建议永远待审」；勿再立项 |

### 本轮口径纠正（同步各处）

1. `motion_standard` MS1.6 = 14 一级 + 14 二级 = **28 类**（MS1.6 补齐 移动/检查/机器自动 描述格式；41 为 MS1.0 历史值）；`va_rules` RV3.64 = **44 类**。
2. **分类不查词表**（motion 6 类硬编码、hand 恒「其他」）；**描述模板与 SOP 动词查 `motion_standard`**。
3. conf：仅 hand 用 `median(confs)`；默认 motion 是 0.9 起规则扣分。
4. `AiBatchConfirm` 与分片上传已接入（AIS-P1-2/3）；`confAdj` 仍为死字段。
5. 候选层有 `start_ms/end_ms`，但落库被 cursor 重排丢弃（R13）。

## 八、统一身份认证与 Keycloak 服务器接入准备

> 状态基准：2026-11-29。应用侧已有 OIDC 实现；仓库 `app/api/.env` 中 OIDC 关闭。目标服务器运行时开关及 Keycloak client/组是否已配置，本轮无法现场核验。参考外部《ie-platform 接入 Keycloak 配置指南》，执行前先对齐本节差异与授权边界。

| 项目 | 实际状态 / 待确认 |
|---|---|
| 应用能力 | 授权码 + PKCE S256、Discovery/JWKS RS256 验签、准入组校验、OIDC 成功后签发本地 JWT 已实现；仓库 `app/api/.env` 中 `AUTH_OIDC_ENABLED=false`，目标服务器运行时值未核验。 |
| 页面入口 / OIDC 回调 | 当前目标统一为页面 `https://iame.ap.inalfa.local:8092` 与回调 `https://iame.ap.inalfa.local:8092/api/auth/oidc/callback`；该目标尚未在服务器验证，不代表已切换。8092 尚未检查占用或配置 IIS/ARR；确认可用后，Keycloak redirect URI 与 `AUTH_OIDC_REDIRECT_URI` 必须逐字一致。详细步骤见 [`docs/identity/KEYCLOAK-SERVER-SETUP.md`](../../../docs/identity/KEYCLOAK-SERVER-SETUP.md)。 |
| issuer / API 监听 | 指南给定 issuer `https://sso.ap.inalfa.local/realms/inalfa`。API 默认监听 `127.0.0.1:3001`；外部 8092 应由 IIS/ARR 转发到实际 API 监听端口，指南中的内部 18092 仅为建议值。项目显式关闭 Express `trust proxy`，不要为 OIDC 擅自开启；生产使用固定回调地址。 |
| client / group 命名 | 配置指南保持现有 D8 默认 `ie-platform` / `app-ie`；参考指南的 `iep-prod` / `app-iep` 仅为备选，若切换须由平台/用户确认并同步调整 client 与准入组。 |
| 身份映射 | 代码先用 ID Token 的 `preferred_username` 查只读 `CN_AME_SSO_User.login_name`，再按中央 employee_no / `system_code=ie` 映射本地用户；需与身份平台确认 claim 与目录字段的对应关系。`CN_AME_SSO_User`、`CN_AME_SSO_UserMap` 仍严格只读。 |
| 自动建档与权限 | 当前 `AUTH_OIDC_AUTO_PROVISION` 默认开启；中央目录有、本地无时会写入 `t_user`、`t_user_role` 并赋 `viewer`。是否自动建档、首批准入成员及默认权限需确认；运行期写入必须限于白名单且另行取得所需授权。 |
| 实例数 / 登录模式 | OIDC state 与一次性 OTK 目前存于进程内存，仅支持单 API 实例；多实例需先设计共享状态存储。建议试点阶段保留本地登录双轨（`AUTH_LOCAL_LOGIN_ENABLED=true`），关闭本地登录需另行确认。 |
| 尚未执行 / 待现场核验 | 本轮未访问或修改 Keycloak，未读取/配置 client secret，未改生产服务器环境，未启用 OIDC，未操作数据库；现有 Keycloak group/client/mapper 是否已创建须由平台侧回读确认。 |

### 配置文档已就绪；服务器实施仍待确认与授权

已创建 [`docs/identity/KEYCLOAK-SERVER-SETUP.md`](../../../docs/identity/KEYCLOAK-SERVER-SETUP.md)，包括 Keycloak/IIS/ARR 设置步骤和 `.env` 相关配置清单。以下步骤仍是待执行项，不代表生产环境已配置：

1. 确认 client/group 命名、`preferred_username` 对照关系、准入成员、自动建档策略及是否保持本地登录。
2. 在目标服务器确认外部端口 8092 空闲后配置 HTTPS IIS 绑定与 ARR 转发；若端口被占用，重新确认候选端口再修改登记值。页面入口与 OIDC 回调共用该 HTTPS 端口。
3. 在 Keycloak `inalfa` realm 建立顶层准入组与 confidential client；仅启用 Standard Flow，关闭 Implicit / Direct Access Grants / Frontchannel Logout，启用 PKCE S256；groups mapper 写入 ID Token，`full.path=false`。
4. 按已确认值配置部署环境：`AUTH_OIDC_ISSUER=https://sso.ap.inalfa.local/realms/inalfa`、client ID/secret、`AUTH_OIDC_REDIRECT_URI=https://iame.ap.inalfa.local:8092/api/auth/oidc/callback`、准入组、`AUTH_OIDC_SYSTEM_CODE=ie`；secret 由受 ACL 保护的运行环境注入，禁止写入仓库、日志或聊天。
5. 先完成 Keycloak discovery、回调匹配、组内/组外用户、身份映射、权限和退出验证；启用生产 OIDC 前须取得单独书面授权。保持 HTTPS 证书链正常验证，不使用关闭 TLS 证书校验的测试代码。
6. 不执行数据库迁移；如选择自动建档，明确其仅写 `CN_AME` 白名单内的 `t_user`、`t_user_role`，并按项目授权流程处理。

## 九、工作台视频格式兼容与转码等待体验（2026-12-18）

| 事项 | 状态 | 验收判据 | 边界 |
|---|---|---|---|
| H.264 兼容视频优先 stream-copy 封装；音频不作为单独转码理由 | ✅ 本机完成 | 原片优先；兼容 H.264/yuv420p 视频流通过 MP4 stream-copy 与 faststart 封装；格式不兼容或封装失败进入后台 HLS；不支持的音频不触发视频重编码，处理输出统一 `-an` | HLS 编码路径保留宽度封顶；不新增表 |
| 上传和处理进度分开展示；失败后给出完整转码选择及重拍建议 | ✅ 本机完成 | 复用 `t_video_derivative` 持久队列；按 FFmpeg 输出时长回报 0–100%；HLS 失败/不可播时，实测 8 秒样片估算完整 MP4 转码区间，确认后后台处理 | 仅给既有 `t_video_derivative` 增加 `progress_pct` 幂等迁移；生产迁移/部署待单独授权 |

