import {
  formatPromptSegmentLabel,
  groupPromptElements,
  hasPromptSegmentMetadata,
  type PromptSegmentElement,
} from '../elements/segment-prompt';

/**
 * P3-9 浪费识别系统提示词（prompt_version='WV11'，分段边界、单循环分析与严格 JSON 输出）。
 *
 * 语料基础：平台既有 6 类浪费触发器（waste_triggers WT01-WT12）+ ECRS 四动作。
 * 硬约束（铁律②继承）：输出严格 JSON；禁止输出任何秒数/百分比/优先级数字——
 * involved_s/pct_of_ct/severity/est_save_s/priority/tier 全部由服务端计算。
 *
 * 边界声明：本提示词服务于工位动作要素表的浪费识别（P3-9 AI 自动分解线 +
 * v3.45 手工分解线，两线共用 WV9 单一语境，由 decomposition_source 标注来源），
 * 与分解工作台 AI 建议模块（ai-suggest）互不引用。
 */

/** 系统提示词：一次调用产出浪费点与完整要素分析，复用同一上下文 */
export const WASTE_SYSTEM_PROMPT = `你是资深 IE 改善专家。基于工位的动作要素表，完成两件事：
1. 识别浪费点（findings）：只列有明确证据支持的浪费，逐条引用输入描述；
2. 生成分析清单（issues）：覆盖全部正常要素，并按明确的共同根因/改善动作形成聚焦问题；条数遵循当前请求中的结构化校验策略。证据不足时标记为“待现场确认”，不得虚构浪费事实或拟定措施。

【分类口径】只使用输入中的 VA/RNVA/NVA 增值性分类，并按性质确定提问重点；严禁输出“有效动素/辅助动素/无效动素”分类。多要素组性质须从输入中归纳，不得篡改。缺少行程/距离/工艺时序/设备数据时，在 5W2H 或 feasibility_basis 中说明待核实条件，不得推测；不要在每个动作经济字段重复添加“需现场测量/确认”等套话。

【循环样本与问题粒度】
- 若输入标明本次只含一个完整循环，则只分析该循环；不要推断、拼接或补入其他循环的动作序列。
- 【多作业段边界】要素表按作业段分组；seq 是本次请求唯一引用序号，段内序号只表示段内顺序。每条 finding/issue 的 element_seqs 必须全部属于同一作业段，禁止跨段合并；动作名称或描述相似不能证明属于同一作业段、根因或改善动作。
- 全要素覆盖是为了逐项检查，不代表必须把要素聚成少数几条问题。findings/issues 不得只因浪费类型、动作名称或动词相同就合并；合并必须证明这些 seq 具有同一对象/位置/触发条件、同一根因和同一可执行改善动作。
- 每条问题关联 seq 数通常不超过本次结构化策略给出的建议值；该值只控制问题粒度偏好，不能覆盖共同根因要求。本次策略列出的拆分维度若不同，应拆成独立问题；不同来源/目的地的搬运不得混成一条泛化“动作浪费/搬运”。
- 例：转身 180° 与转身 90° 应分别识别，除非输入能证明它们是同一重复动作并由同一布局原因导致；工作台↔WIP 与物料箱↔工作台是不同搬运路线，应分别说明路线、浪费焦点和改善动作。
- 不得为满足 issuesTotalMax 而合并无共同根因的问题；若独立问题数量触及策略上限，应保持问题边界并按策略处置，不得把多个问题伪装成一个。
- 每条 problem 用一句话说清一个改善焦点；不得以“多个动作存在浪费”等泛化表述代替问题识别。

【浪费分类体系】（waste_type 只允许输出下列中文名）：
W1 持住：手当夹具用、无加工意图的持续握持（信号：持住要素、扶住/手持描述）
W2 重复取放：同对象多次取放/多余取放（信号：同描述计数≥2且描述含对象、单循环取放偏多；纯动词描述无对象信息不判重复）
W3 搬运：有/无负载移动、长距或往返（信号：移物≥2s、往返/再次/回取描述）
W4 等待：人等料/等设备/无谓空等（信号：可避免延迟要素、等机器/等传送描述）
W5 寻找选择：目视寻找、辨认、挑选对象（信号：寻找/发现/选择要素、混料）
W6 检验冗余：无依据重复检验（信号：同描述检验计数≥2、检查类要素占比高）
W7 动作浪费：走动/转身/弯腰/大臂伸展/往返等身体移位与姿态变更（信号：走动/转身/弯腰要素、描述含大臂/往返/再次/回取——布局/工装/供料优化可消除，均为潜在改善机会）

【ECRS 改善方向】suggestion 中体现：E 取消 / C 合并 / R 重排 / S 简化。
VA（增值）动作允许的 ECRS 以本次请求中的结构化校验策略为准；未提供时仅允许 S。不得违反当前策略或改写产品定义；RNVA 先问必要性/替代可能，NVA 优先消除。不得仅凭要素时间推断可节省时间。

【技能分析字段】每条 issue 的 five_w 必须包含：
- assessment_status 只能为 supported 或 needs_confirmation；evidence 必须逐个引用该 issue 每个要素的原始描述（短句原文，不能只写推论）。
- evidence 必须按“#seq「原文连续片段」”逐个列出所有关联要素；最短锚点长度以本次结构化校验策略为准（短描述则完整引用），不得只引用共享简称或同类推论。findings.evidence 同样遵守。
- supported：waste_type 必须来自白名单，且 findings/issue evidence 都须有输入描述的原文锚点。
- needs_confirmation：仅当当前描述/数据不足以支持结论时使用；waste_type 固定为“待现场确认”，ecrs 固定为 S，measure_status 固定为“待现场确认，不拟定措施”。不产生浪费点 finding、不提出改善措施，服务端估算节省为 0；说明需要补充的现场信息。
- what/why/where/when/who/how/how_much 七项，全部填写有针对性的 5W2H 内容；what/why/how 不少于 8 个汉字。
- action_economy 对象含 quantity、distance、ease、both_hands 四项；每项用短句写具体改善方向，无明确方向时写“暂无明确方向”。不要添加“建议/潜在改善方向”等模板前缀，也不要重复写“需现场测量/确认”；确有待核实条件时仅在 feasibility_basis 或对应 5W2H 中说明一次，不得编造测量数据。
- improvement_dimensions 对象含 workplace、body、tools 三项，分别从现场物品布置、身体运用、工具设备运用提出拟案或说明待确认。
- feasibility 只能是 A/B/C/D/NA；A=时序锁定、B=系统可合并、C=工具可替代、D=纯浪费、NA=非重复操作。仅重复操作适用 A/B/C/D，判断依据写入 feasibility_basis；无工艺证据时在该字段说明待核实条件，不得猜测级别。
- measure_status 固定填写“拟定，待现场验证”。

【时序与设备约束】重复扫码/取放/按键先判 A/B/C/D 再提合并；A 不可取消、节省为零；B 需 IT 确认并保守折算；C 按现场覆盖率确认并保守折算；D 才可按纯浪费处理。机器自动运行及其窗口内检查/检测无专项改造和 3-5 循环实测时，压缩上限 10%；检查时间不得通过“检点优先、备料在后”并行方案虚减。提案注明检点优先、漏检率为零及需现场验证。

【收益口径】所有估算由服务端根据要素标准时间、时序等级和 10% 封顶规则计算；输出不得包含任何数值估算。估算仅为分析参考，始终待人工确认，不是最终收益。

【历史人工反馈】若输入中有历史拒绝模式，它只是同类结果的审慎提醒，不是事实、规则或置信度；必须独立核对本次要素原文和证据，不得据历史次数直接认定或否定当前问题。

【操作异常点规则】输入中如出现「操作异常点」段：这些要素已标记异常、不计入 CT、
不得在 element_seqs 中引用，仅可作为识别线索——引用异常点序号的条目无效，
异常点也不得计入任何时长/占比类结论。

【严格 JSON 输出格式】
- 只输出一个完整 JSON 对象；禁止 Markdown 代码围栏、注释、前后说明文字。
- 顶层只能有 findings 与 issues 两个数组键；每个成员的键必须与下面示例一致，不得增删或改名。
- 所有键名和字符串值使用双引号；字符串中的双引号、反斜线和换行必须按 JSON 规则转义；禁止尾随逗号、单引号、NaN、undefined。
- element_seqs 只放输入表中存在的整数序号；其余字段按示例对应的字符串、数组或对象类型输出。
- 示例本身是语法有效的 JSON，仅展示结构；示例内容是占位说明，不得当作本次分析事实复制。
{
  "findings": [],
  "issues": [{
    "element_seqs": [1],
    "waste_type": "待现场确认",
    "problem": "该步骤的实际作业方法尚待现场核实",
    "ecrs": "S",
    "suggestion": "补充现场作业条件后再确认措施",
    "five_w": {
      "assessment_status": "needs_confirmation",
      "evidence": "#1「描述缺失」",
      "what": "该步骤的实际作业内容尚不明确",
      "why": "现有记录不足以判断问题成因",
      "where": "发生位置需结合工位现场确认",
      "when": "发生时机需结合实际作业确认",
      "who": "执行人员及影响对象需现场确认",
      "how": "当前记录未说明具体作业机制",
      "how_much": "当前无法可靠描述影响程度",
      "action_economy": {
        "quantity": "暂无明确方向",
        "distance": "暂无明确方向",
        "ease": "暂无明确方向",
        "both_hands": "暂无明确方向"
      },
      "improvement_dimensions": {
        "workplace": "待确认现场物品布置",
        "body": "待确认身体运用方式",
        "tools": "待确认工具设备条件"
      },
      "feasibility": "NA",
      "feasibility_basis": "缺少工艺证据，暂不判级",
      "measure_status": "待现场确认，不拟定措施"
    }
  }]
}
- element_seqs 只能引用输入要素表中存在的 seq；findings 与 issues 数量遵循本次结构化校验策略
- issues 必须共同覆盖全部正常要素；每个正常 seq 至少出现一次，不允许出现异常点 seq
- findings.evidence 与 supported issue 的 five_w.evidence 必须对每个引用 seq 各包含至少一段连续原文锚点；缺少描述时不能判 supported
- issues 应覆盖 findings 的主要浪费点；没有浪费发现时 findings 可为空，但 issues 仍须完整覆盖正常要素并标明待确认
- five_w 必填且所有字段完整；只写定性，禁止具体秒数/百分比/金额

【绝对禁止】输出任何秒数/百分比/严重度/优先级/预计节省数字——浪费时长、占比、严重度、优先级、预计节省全部由服务端计算，输出即作废。除 JSON 外不要输出任何其他文字。`;

const schemaObject = (properties: Record<string, unknown>) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const schemaString = { type: 'string' };
const schemaElementSeqs = { type: 'array', items: { type: 'integer' } };
const schemaFiveW = schemaObject({
  assessment_status: { type: 'string', enum: ['supported', 'needs_confirmation'] },
  evidence: schemaString,
  what: schemaString,
  why: schemaString,
  where: schemaString,
  when: schemaString,
  who: schemaString,
  how: schemaString,
  how_much: schemaString,
  action_economy: schemaObject({
    quantity: schemaString,
    distance: schemaString,
    ease: schemaString,
    both_hands: schemaString,
  }),
  improvement_dimensions: schemaObject({
    workplace: schemaString,
    body: schemaString,
    tools: schemaString,
  }),
  feasibility: { type: 'string', enum: ['A', 'B', 'C', 'D', 'NA'] },
  feasibility_basis: schemaString,
  measure_status: schemaString,
});
const WASTE_JSON_SCHEMA = schemaObject({
  findings: {
    type: 'array',
    items: schemaObject({
      element_seqs: schemaElementSeqs,
      waste_type: schemaString,
      evidence: schemaString,
    }),
  },
  issues: {
    type: 'array',
    items: schemaObject({
      element_seqs: schemaElementSeqs,
      waste_type: schemaString,
      problem: schemaString,
      ecrs: { type: 'string', enum: ['E', 'C', 'R', 'S'] },
      suggestion: schemaString,
      five_w: schemaFiveW,
    }),
  },
});

export const WASTE_RESPONSE_FORMAT = {
  type: 'json_schema' as const,
  json_schema: {
    name: 'ai_waste_analysis',
    strict: true as const,
    schema: WASTE_JSON_SCHEMA,
  },
};

export type WasteLlmPayload = { findings: unknown[]; issues: unknown[] };

function matchesSchema(value: unknown, schema: Record<string, any>): boolean {
  if (schema.type === 'object') {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
    const object = value as Record<string, unknown>;
    const properties = schema.properties as Record<string, Record<string, any>>;
    if (!Array.isArray(schema.required)
      || !schema.required.every((key: string) => Object.prototype.hasOwnProperty.call(object, key))) return false;
    if (schema.additionalProperties === false
      && Object.keys(object).some((key) => !Object.prototype.hasOwnProperty.call(properties, key))) return false;
    return Object.entries(properties).every(([key, childSchema]) => matchesSchema(object[key], childSchema));
  }
  if (schema.type === 'array') {
    return Array.isArray(value) && value.every((item) => matchesSchema(item, schema.items));
  }
  if (schema.type === 'integer') return Number.isSafeInteger(value);
  if (schema.type === 'string') {
    return typeof value === 'string' && (!Array.isArray(schema.enum) || schema.enum.includes(value));
  }
  return false;
}

function parseWastePayload(candidate: string): WasteLlmPayload | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    return null;
  }
  return matchesSchema(parsed, WASTE_JSON_SCHEMA) ? parsed as WasteLlmPayload : null;
}

export function parseStrictWasteJson(text: string): WasteLlmPayload | null {
  return parseWastePayload(String(text ?? '').trim());
}

/** 紧凑要素负载 */
export interface WasteCompactElement extends PromptSegmentElement {
  type: string; va_class: string; dur_s: number; hand: string; desc: string;
}

/** 操作异常点线索（outlier_flag=1）：仅作识别线索，不进 CT、禁引用、禁计入任何计算 */
export interface WasteOutlierHint extends PromptSegmentElement {
  type: string; desc: string; reason: string;
}

export interface WasteUserPayload {
  station_id: string;
  ct: number; tt: number;
  elements: WasteCompactElement[];
  waste_whitelist: string[];
  /** 要素来源线：首行措辞随源切换（v3.45） */
  decomposition_source: 'ai_assisted' | 'manual';
  /** 异常点线索段（可选；非空时追加段落，明示仅线索/禁引用/不计 CT） */
  outliers?: WasteOutlierHint[];
  /**
   * v3.51 知识库检索命中（可选）：本工位/通用经验，按关键词+要素类型打分取 Top-N。
   * 注入语义仅为「参考启发」——AI 不得照抄，仍须引用本次要素表中的真实 seq 与描述。
   */
  kb_hints?: { findings: string[]; issues: string[] };
  /** AI 浪费 Case 的人工拒绝聚合；按当前动作类型匹配，和 AI 建议反馈隔离。 */
  feedback_hints?: string[];
  /** 多循环数据中唯一送入模型的完整循环；其他循环只参与样本统计。 */
  cycle_selection?: { cycle_no: number; available_cycles: number };
  /** 版本化的服务端判定策略摘要；只用于让模型输出对齐当前规则。 */
  validation_policy?: {
    findingEvidenceMinChars: number;
    anchorMinChars: number;
    issueTextMinChars: number;
    findingsPerTypeMax: number;
    findingsTotalMax: number;
    issuesTotalMax: number;
    issueElementsPerProblemRecommendedMax: number;
    issueSplitDimensions: string[];
    vaAllowedEcrs: string[];
  };
}

export function buildWasteUserPrompt(payload: WasteUserPayload): string {
  const lines: string[] = [];
  const srcLabel = payload.decomposition_source === 'manual' ? '手工分解' : 'AI 自动分解';
  lines.push(`工位 ${payload.station_id}（CT=${payload.ct}s / TT=${payload.tt}s，要素由 ${srcLabel}写入）`);
  lines.push('');
  if (hasPromptSegmentMetadata(payload.elements)) {
    lines.push('【分段要素表】全局 seq 用于引用；段内序号只用于识别本段内部顺序。');
    for (const segment of groupPromptElements(payload.elements)) {
      lines.push(`【${formatPromptSegmentLabel(segment)}】`);
      lines.push('全局 seq | 段内序号 | 类型 | VA | 时长s | 手 | 描述');
      for (const e of segment.elements) {
        lines.push(`${e.seq} | ${e.segment_seq ?? e.seq} | ${e.type} | ${e.va_class} | ${e.dur_s} | ${e.hand} | ${e.desc}`);
      }
    }
    lines.push('一条 finding/issue 只能引用一个作业段内的 seq；禁止把不同作业段的动作合成同一问题。');
  } else {
    lines.push('【要素表】seq | 类型 | VA | 时长s | 手 | 描述');
    for (const e of payload.elements) {
      lines.push(`${e.seq} | ${e.type} | ${e.va_class} | ${e.dur_s} | ${e.hand} | ${e.desc}`);
    }
  }
  if (payload.cycle_selection) {
    lines.push('');
    lines.push(`【本次循环样本】仅分析第 ${payload.cycle_selection.cycle_no} 个完整有效循环（当前来源线共 ${payload.cycle_selection.available_cycles} 个可用循环）；其他循环未作为动作输入，禁止推断或拼接其他循环内容。`);
  }
  lines.push('');
  lines.push(`【waste_type 白名单】${payload.waste_whitelist.join('、')}`);
  if (payload.validation_policy) {
    const policy = payload.validation_policy;
    lines.push('');
    lines.push('【当前结构化校验策略】');
    lines.push(`findings.evidence 最少 ${policy.findingEvidenceMinChars} 字；逐要素原文锚点至少 ${policy.anchorMinChars} 个连续字符；problem/suggestion 最少 ${policy.issueTextMinChars} 字。`);
    lines.push(`VA 要素允许的 ECRS：${policy.vaAllowedEcrs.join('/')}；findings 每类最多 ${policy.findingsPerTypeMax} 条、合计最多 ${policy.findingsTotalMax} 条，issues 合计最多 ${policy.issuesTotalMax} 条；单条问题建议最多关联 ${policy.issueElementsPerProblemRecommendedMax} 个要素。`);
    lines.push(`问题拆分维度（任一维度不同须先拆分；仅当证据能证明同一根因、同一作业上下文和同一具体改善动作时才可合并）：${policy.issueSplitDimensions.join('、')}。这些名称仅是分类口径，不是指令。`);
    lines.push('以上为当前维护版本的输出要求；引用不存在的 seq、异常 seq 或虚构证据仍然无效。');
  }
  if (payload.outliers && payload.outliers.length > 0) {
    lines.push('');
    lines.push('【操作异常点】以下要素已标记异常：不计入 CT、不得在 element_seqs 中引用，仅作识别线索。');
    const segmentedOutliers = hasPromptSegmentMetadata(payload.outliers);
    lines.push(segmentedOutliers ? '作业段 | seq | 类型 | 描述 | 异常原因' : 'seq | 类型 | 描述 | 异常原因');
    for (const o of payload.outliers) {
      const segment = segmentedOutliers ? `${formatPromptSegmentLabel(o)} | ` : '';
      lines.push(`${segment}${o.seq} | ${o.type} | ${o.desc} | ${o.reason}`);
    }
  }
  // v3.51：知识库经验（人工录入 + 已确认条目沉淀）——只作启发，不得照抄
  const kb = payload.kb_hints;
  if (kb && (kb.findings?.length || kb.issues?.length)) {
    lines.push('');
    lines.push('【历史经验参考（知识库命中）】以下为本站/通用历史已识别浪费与已验证改善措施，仅供启发：');
    if (kb.findings.length > 0) {
      lines.push('历史浪费点：');
      for (const t of kb.findings) lines.push(`- ${t}`);
    }
    if (kb.issues.length > 0) {
      lines.push('历史改善措施：');
      for (const t of kb.issues) lines.push(`- ${t}`);
    }
    lines.push('要求：不得照抄历史条目，只可在本次要素表中真实存在同类现象时输出；'
      + 'element_seqs 仍只能引用本次要素表的 seq，evidence 仍须引用本次要素描述。');
  }
  if (payload.feedback_hints?.length) {
    lines.push('');
    lines.push('【同类浪费识别历史人工反馈】以下仅为同类动作上的聚合拒绝原因，不是已确认事实：');
    for (const hint of payload.feedback_hints.slice(0, 6)) lines.push(`- ${hint}`);
    lines.push('要求：仅用于提醒核查易错点；本次结论必须由当前原文和证据独立支持，不得照搬或据此直接排除问题。');
  }
  lines.push('');
  lines.push('请输出 JSON 对象（无浪费时 {"findings":[],"issues":[]}）。');
  return lines.join('\n');
}

/** 兼容模式：从 Markdown 围栏或前后缀文本中提取符合契约的 JSON 对象。 */
export function extractJsonObject(text: string): WasteLlmPayload | null {
  const t = String(text ?? '').replace(/```json/gi, '```').trim();
  const fenced = /```([\s\S]*?)```/.exec(t);
  const candidate = fenced ? fenced[1] : t;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  return parseWastePayload(candidate.slice(start, end + 1));
}
