const assert = require('node:assert/strict');
const {
  WASTE_PROMPT_VERSION,
  checkWastePayload,
} = require('../dist/src/modules/ai-waste/validator.js');
const { buildWasteUserPrompt } = require('../dist/src/modules/ai-waste/prompt.js');
const {
  PROMPT_VERSION,
  validateSuggestions,
} = require('../dist/src/modules/ai-suggest/validator.js');
const { buildSuggestUserPrompt } = require('../dist/src/modules/ai-suggest/prompt.js');

const elements = [
  {
    seq: 1, segment_id: 'seg-left', segment_no: 1, segment_name: '左侧装配',
    segment_seq: 1, segment_kind: 'per_piece',
    type: '拿取', va_class: 'NVA', dur_s: 1, std_time: 1, hand: '左手', desc: '拿取左侧零件',
  },
  {
    seq: 2, segment_id: 'seg-right', segment_no: 2, segment_name: '右侧检查',
    segment_seq: 1, segment_kind: 'per_piece',
    type: '拿取', va_class: 'NVA', dur_s: 1, std_time: 1, hand: '右手', desc: '拿取右侧零件',
  },
];

assert.equal(WASTE_PROMPT_VERSION, 'WV11');
assert.equal(PROMPT_VERSION, 'PV2');

const wastePrompt = buildWasteUserPrompt({
  station_id: 'S1', ct: 2, tt: 3, elements, waste_whitelist: ['搬运'],
  decomposition_source: 'manual',
});
assert.match(wastePrompt, /第 1 段 · 左侧装配/);
assert.match(wastePrompt, /第 2 段 · 右侧检查/);
assert.match(wastePrompt, /段内序号/);
assert.match(wastePrompt, /一条 finding\/issue 只能引用一个作业段/);

const suggestPrompt = buildSuggestUserPrompt({
  station_id: 'S1', ct: 2, tt: 3, process_type: '装配', elements,
  wastes: [{ waste: '搬运', evidence: '涉及物料移动', seqs: [1, 2] }],
  waste_whitelist: ['搬运'], factor_levels: [0.5, 1],
});
assert.match(suggestPrompt, /第 1 段 · 左侧装配/);
assert.match(suggestPrompt, /第 2 段 · 右侧检查/);
assert.match(suggestPrompt, /第 1 段 · 左侧装配 · 单件：1；第 2 段 · 右侧检查 · 单件：2/);
assert.match(suggestPrompt, /每条建议只能引用一个作业段/);

const wasteContext = {
  elements,
  ct: 2,
  wasteWhitelist: ['搬运'],
  requireFullAnalysis: true,
};
const crossFinding = checkWastePayload([{
  element_seqs: [1, 2],
  waste_type: '搬运',
  evidence: '拿取左侧零件并拿取右侧零件，存在移动作业',
}], [], wasteContext);
assert(crossFinding.trace.some((item) => item.rule === 'W1.7' && item.hit));
assert.match(crossFinding.batchBlocked, /跨作业段引用/);

const needsConfirmationIssue = (seq) => ({
  element_seqs: [seq],
  waste_type: '待现场确认',
  problem: '当前记录不足以确认该作业是否存在可改善的问题',
  ecrs: 'S',
  suggestion: '暂不提出改善措施，补充现场信息后再判断作业条件',
  five_w: {
    assessment_status: 'needs_confirmation',
    evidence: `#${seq}「${elements[seq - 1].desc}」`,
    what: '当前记录无法确认该动作是否存在异常或浪费',
    why: '现有输入没有提供足够信息说明动作产生的原因',
    where: '发生位置需结合对应作业段的实际工位确认',
    when: '发生时机需结合现场完整作业循环确认',
    who: '执行人员与受影响对象需由现场人员确认',
    how: '当前记录没有说明该动作的具体发生机制',
    how_much: '目前无法根据现有资料判断影响范围',
    action_economy: {
      quantity: '暂无明确方向',
      distance: '暂无明确方向',
      ease: '暂无明确方向',
      both_hands: '暂无明确方向',
    },
    improvement_dimensions: {
      workplace: '待确认对应作业段的现场物品布置',
      body: '待确认实际身体运用方式',
      tools: '待确认工具与设备条件',
    },
    feasibility: 'NA',
    feasibility_basis: '缺少工艺证据，暂不判级',
    measure_status: '待现场确认，不拟定措施',
  },
});
const crossIssue = checkWastePayload([], [
  {
    ...needsConfirmationIssue(1),
    element_seqs: [1, 2],
    five_w: {
      ...needsConfirmationIssue(1).five_w,
      evidence: '#1「拿取左侧零件」；#2「拿取右侧零件」',
    },
  },
], wasteContext);
assert(crossIssue.trace.some((item) => item.rule === 'W1.7' && item.hit));
assert.match(crossIssue.batchBlocked, /跨作业段引用/);

const oneSegmentElements = elements.map((element) => ({
  ...element, segment_id: 'seg-one', segment_no: 1, segment_name: '同一作业段',
}));
const sameSegment = checkWastePayload([], [
  needsConfirmationIssue(1),
  needsConfirmationIssue(2),
], {
  elements: oneSegmentElements,
  ct: 2,
  wasteWhitelist: [],
  requireFullAnalysis: true,
});
assert.equal(sameSegment.batchBlocked, null);

const suggestionResult = validateSuggestions([{
  element_seqs: [1, 2],
  waste_type: '搬运',
  method: 'S',
  factor: 0.5,
  measure: '调整搬运路径并分别核查两个作业段的物料位置',
}], {
  elements: elements.map((element) => ({
    element_id: `e-${element.seq}`,
    seq: element.seq,
    type: element.type,
    va_class: element.va_class,
    dur_s: element.dur_s,
    std_time: element.std_time,
    hand: element.hand,
    desc: element.desc,
    segment_id: element.segment_id,
    segment_no: element.segment_no,
    segment_name: element.segment_name,
  })),
  ct: 2,
  wastes: [],
  factorSet: [0.5, 1],
  wasteWhitelist: ['搬运'],
  customDict: [],
  batchCeiling: 0.5,
});
assert.equal(suggestionResult.items.length, 0);
assert(suggestionResult.trace.some((item) => item.rule === 'R1.7' && item.disposition === 'drop'));

console.log('Segment-aware AI prompts and reference validation: PASS');
