const assert = require('node:assert/strict');
const {
  aggregateCycleElements,
  computeCycleMetrics,
  requiredCycleSamples,
} = require('../dist/src/modules/elements/cycle-metrics.js');
const { validateSubmission } = require('../dist/src/modules/elements/validation.js');
const samplePolicy = require('../../config/rules/cycle_sample_policy.json');

const validationElement = {
  seq: 1, start_ms: 0, dur_s: 3.2, hand: 'R', type: '移物', desc: '取前壳',
  va_class: 'VA', rating: 1, allowance: 0.15,
};
const validationPolicy = {
  min_cycles: samplePolicy.min_cycles,
  cv_threshold: samplePolicy.cv_threshold,
  high_cv_min_cycles: samplePolicy.high_cv_min_cycles,
};
const twoCycleValidation = validateSubmission({
  elements: [validationElement], cycle_count: 2, cv: 0.2, ...validationPolicy,
}, { 移物: 'VA' }, {});
assert.ok(twoCycleValidation.errors.some((issue) => issue.code === 'V3' && /不足3个/.test(issue.message)));
assert.ok(!twoCycleValidation.errors.some((issue) => issue.code === 'V3' && /CV/.test(issue.message)));
const threeHighCvValidation = validateSubmission({
  elements: [validationElement], cycle_count: 3, cv: 0.2, ...validationPolicy,
}, { 移物: 'VA' }, {});
assert.ok(!threeHighCvValidation.errors.some((issue) => issue.code === 'V3'));

const cycles = [
  { cycle_id: 'c1', cycle_no: 1, start_ms: 0, end_ms: 10000, good_qty: 1, status: 'normal', include_in_stats: 1 },
  { cycle_id: 'c2', cycle_no: 2, start_ms: 10000, end_ms: 30000, good_qty: 2, status: 'normal', include_in_stats: 1 },
  { cycle_id: 'c3', cycle_no: 3, start_ms: 30000, end_ms: 50000, good_qty: 1, status: 'abnormal', include_in_stats: 0 },
];
const elements = [
  { element_id: 'e1', cycle_id: 'c1', cycle_action_key: 'a1', seq: 1, start_ms: 1000, dur_s: 2, std_time: 3, outlier_flag: 0, type: '拿取', hand: 'L', desc: '拿取零件', va_class: 'VA' },
  { element_id: 'e2', cycle_id: 'c2', cycle_action_key: 'a1', seq: 2, start_ms: 11000, dur_s: 6, std_time: 5, outlier_flag: 0, type: '拿取', hand: 'L', desc: '拿取零件', va_class: 'VA' },
  { element_id: 'e3', cycle_id: 'c2', cycle_action_key: 'a2', seq: 3, start_ms: 18000, dur_s: 1, std_time: 99, outlier_flag: 1, type: '检查', hand: 'R', desc: '异常检查', va_class: 'NVA' },
  { element_id: 'e4', cycle_id: 'c3', cycle_action_key: 'a1', seq: 4, start_ms: 30000, dur_s: 40, std_time: 40, outlier_flag: 0, type: '拿取', hand: 'L', desc: '拿取零件', va_class: 'VA' },
];

const metrics = computeCycleMetrics(cycles, elements);
assert.equal(metrics.sample_count, 2);
assert.equal(metrics.total_good_qty, 3);
assert.equal(metrics.average_batch_ct, 14.5);
assert.equal(metrics.observed_ct_average, 9.67);
assert.equal(metrics.standard_ct_average, 2.67);
assert.ok(Math.abs(metrics.cv - (Math.sqrt(0.125) / 9.75)) < 1e-10);
assert.equal(metrics.excluded_outlier_element_count, 1);
assert.equal(metrics.excluded_outlier_duration_s, 1);

const machineParallelCycles = [
  { cycle_id: 'machine-c1', cycle_no: 1, start_ms: 0, end_ms: 10000, good_qty: 1, status: 'normal', include_in_stats: 1 },
  { cycle_id: 'machine-c2', cycle_no: 2, start_ms: 10000, end_ms: 30000, good_qty: 2, status: 'variant', include_in_stats: 1 },
];
const machineParallelElements = [
  { element_id: 'person-c1', cycle_id: 'machine-c1', cycle_action_key: 'person', seq: 1, start_ms: 1000, dur_s: 4, std_time: 4, outlier_flag: 0, type: '装配', hand: 'R', desc: '固定零件', va_class: 'VA', rating: 1, allowance: 0 },
  { element_id: 'person-c2', cycle_id: 'machine-c2', cycle_action_key: 'person', seq: 1, start_ms: 11000, dur_s: 8, std_time: 8, outlier_flag: 0, type: '装配', hand: 'R', desc: '固定零件', va_class: 'VA', rating: 1, allowance: 0 },
  { element_id: 'machine-c1-a', actor_kind: 'machine', cycle_id: 'machine-c1', seq: 2, start_ms: 2000, dur_s: 4, std_time: 0, outlier_flag: 0, type: '机器自动', hand: 'B', desc: '设备压合', va_class: 'NVA' },
  { element_id: 'machine-c1-b', actor_kind: 'machine', cycle_id: 'machine-c1', seq: 3, start_ms: 5000, dur_s: 3, std_time: 0, outlier_flag: 0, type: '机器自动', hand: 'B', desc: '设备压合', va_class: 'NVA' },
  { element_id: 'machine-c2-a', actor_kind: 'machine', cycle_id: 'machine-c2', seq: 2, start_ms: 11000, dur_s: 10, std_time: 0, outlier_flag: 0, type: '机器自动', hand: 'B', desc: '设备压合', va_class: 'NVA' },
  { element_id: 'machine-c2-b', actor_kind: 'machine', cycle_id: 'machine-c2', seq: 3, start_ms: 20000, dur_s: 8, std_time: 0, outlier_flag: 0, type: '机器自动', hand: 'B', desc: '设备压合', va_class: 'NVA' },
];
const machineParallelAggregation = aggregateCycleElements(machineParallelElements, machineParallelCycles);
assert.equal(machineParallelAggregation.actions.length, 1, 'pure machine observations must not become personnel actions');
assert.equal(machineParallelAggregation.actions[0].std_time, 4);
const machineParallelMetrics = computeCycleMetrics(machineParallelCycles, machineParallelElements);
assert.equal(machineParallelMetrics.standard_ct_average, 4, 'human-machine auxiliary duration does not increase personnel CT');
const humanMachineMetrics = computeCycleMetrics(
  machineParallelCycles,
  machineParallelElements,
  [],
  'human_machine',
);
assert.equal(humanMachineMetrics.standard_ct_average, 4, 'human-machine mode uses personnel CT and ignores auxiliary machine time');
const pureMachineMetrics = computeCycleMetrics(
  machineParallelCycles,
  machineParallelElements,
  [],
  'machine_only',
);
assert.equal(pureMachineMetrics.standard_ct_average, 7.67, 'pure machine CT is interval-union time divided by total good quantity');
assert.equal(pureMachineMetrics.observed_ct_average, 7.67, 'pure machine observed CT uses equipment intervals rather than video cycle span');
assert.equal(pureMachineMetrics.average_batch_ct, 11.5, 'pure machine batch time reflects equipment runtime per observation cycle');
assert.equal(pureMachineMetrics.sample_stdev, 1.77);
assert.ok(Math.abs(pureMachineMetrics.cv - Math.sqrt(3.125) / 7.25) < 1e-10);

const pureMachineValidation = validateSubmission({
  elements: [{
    seq: 1, start_ms: 1000, dur_s: 5, actor_kind: 'machine', hand: 'B',
    type: '机器自动', desc: '设备自动压合', va_class: 'NVA', cycle_id: 'machine-c1',
  }],
  cycle_count: 3,
  cv: 0,
  ...validationPolicy,
}, {}, {});
assert.deepEqual(pureMachineValidation.errors, [], 'pure machine work does not require personnel rating or allowance');
const invalidMachineValidation = validateSubmission({
  elements: [{
    seq: 1, start_ms: 1000, dur_s: 5, actor_kind: 'machine', hand: 'B',
    type: '机器自动', desc: '设备自动压合', va_class: 'NVA', cycle_id: 'machine-c1',
    rating: 1, allowance: 0.15,
  }],
  cycle_count: 3,
  cv: 0,
  ...validationPolicy,
}, {}, {});
assert.ok(invalidMachineValidation.errors.some((issue) => /不使用人员评比或宽放/.test(issue.message)));

const highVariationCycles = [
  { cycle_id: 'v1', start_ms: 0, end_ms: 10000, good_qty: 1, status: 'normal', include_in_stats: 1 },
  { cycle_id: 'v2', start_ms: 10000, end_ms: 30000, good_qty: 1, status: 'normal', include_in_stats: 1 },
];
const highVariationMetrics = computeCycleMetrics(highVariationCycles, []);
assert.ok(Math.abs(highVariationMetrics.cv - (Math.sqrt(50) / 15)) < 1e-10);
assert.equal(requiredCycleSamples(metrics, {
  min_cycles: 3,
  cv_threshold: 0.15,
  high_cv_min_cycles: 3,
}), 3);
assert.equal(requiredCycleSamples(highVariationMetrics, {
  ...validationPolicy,
}), 3);

const aggregated = aggregateCycleElements(elements, cycles);
assert.equal(aggregated.representative_cycle.cycle_id, 'c1');
assert.equal(aggregated.total_good_qty, 3);
assert.equal(aggregated.actions.length, 2);
assert.equal(aggregated.actions[0].desc, '拿取零件');
assert.equal(aggregated.actions[0].sample_cycle_count, 2);
assert.equal(aggregated.actions[0].std_time, 2.67);
assert.equal(aggregated.actions[0].dur_s, 2.67);
assert.equal(aggregated.actions[0].sample_good_qty, 3);
assert.deepEqual(aggregated.actions[0].missing_cycle_numbers, []);
assert.equal(aggregated.actions[1].is_cycle_variation, true);
assert.equal(aggregated.actions[1].outlier_flag, 1);
assert.equal(aggregated.actions[1].std_time, 0);
assert.deepEqual(aggregated.actions[1].outlier_cycle_numbers, [2]);
assert.deepEqual(aggregated.variations.map((item) => item.kind), ['additional']);

const changed = aggregateCycleElements([
  elements[0],
  { ...elements[1], desc: '拿取另一零件' },
], cycles.slice(0, 2));
assert.equal(changed.actions[0].desc, '拿取零件');
assert.equal(changed.variations[0].kind, 'changed');
assert.equal(changed.variations[0].representative_seq, 1);

const missing = aggregateCycleElements([elements[0]], cycles.slice(0, 2));
assert.equal(missing.actions[0].is_cycle_variation, true);
assert.equal(missing.actions[0].std_time, 0);
assert.equal(missing.actions[0].sample_std_time, 3);

const sparseCycles = [
  { cycle_id: 's1', cycle_no: 1, start_ms: 0, end_ms: 10000, good_qty: 1, status: 'normal', include_in_stats: 1 },
  { cycle_id: 's2', cycle_no: 2, start_ms: 10000, end_ms: 20000, good_qty: 1, status: 'normal', include_in_stats: 1 },
  { cycle_id: 's3', cycle_no: 3, start_ms: 20000, end_ms: 30000, good_qty: 1, status: 'normal', include_in_stats: 1 },
];
const sparseElements = [
  { element_id: 's-e1', cycle_id: 's1', cycle_action_key: 'shared', seq: 1, start_ms: 1000, dur_s: 10, std_time: 10, outlier_flag: 0, type: '装配', hand: 'R', desc: '固定零件', va_class: 'VA' },
  { element_id: 's-e3', cycle_id: 's3', cycle_action_key: 'shared', seq: 1, start_ms: 21000, dur_s: 10, std_time: 10, outlier_flag: 0, type: '装配', hand: 'R', desc: '固定零件', va_class: 'VA' },
];
const sparse = aggregateCycleElements(sparseElements, sparseCycles);
assert.equal(sparse.actions.length, 1);
assert.equal(sparse.actions[0].is_cycle_variation, false);
assert.equal(sparse.actions[0].sample_good_qty, 2);
assert.equal(sparse.actions[0].std_time, 10);
assert.deepEqual(sparse.actions[0].missing_cycle_numbers, [2]);
assert.equal(computeCycleMetrics(sparseCycles, sparseElements).standard_ct_average, 10);

const exceptionalCycles = [
  { cycle_id: 'normal', cycle_no: 1, start_ms: 0, end_ms: 10000, good_qty: 1, status: 'normal', include_in_stats: 1 },
  { cycle_id: 'abnormal', cycle_no: 2, start_ms: 10000, end_ms: 50000, good_qty: 1, status: 'abnormal', include_in_stats: 1 },
];
const exceptionalElements = [
  { element_id: 'normal-e', cycle_id: 'normal', cycle_action_key: 'same', seq: 1, start_ms: 1000, dur_s: 8, std_time: 8, outlier_flag: 0, type: '装配', hand: 'R', desc: '装配零件', va_class: 'VA' },
  { element_id: 'abnormal-e', cycle_id: 'abnormal', cycle_action_key: 'same', seq: 1, start_ms: 11000, dur_s: 30, std_time: 30, outlier_flag: 0, type: '装配', hand: 'R', desc: '装配零件', va_class: 'VA' },
];
const exceptionalMetrics = computeCycleMetrics(exceptionalCycles, exceptionalElements);
assert.equal(exceptionalMetrics.sample_count, 2);
assert.equal(exceptionalMetrics.observed_ct_average, 25);
assert.equal(exceptionalMetrics.standard_ct_average, 8);

const overlappingOutliers = computeCycleMetrics([
  { cycle_id: 'overlap', cycle_no: 1, start_ms: 0, end_ms: 10000, good_qty: 1, status: 'normal', include_in_stats: 1 },
], [
  { element_id: 'overlap-a', cycle_id: 'overlap', seq: 1, start_ms: 1000, dur_s: 4, std_time: 4, outlier_flag: 1, type: '装配', hand: 'L', desc: '动作A' },
  { element_id: 'overlap-b', cycle_id: 'overlap', seq: 2, start_ms: 3000, dur_s: 4, std_time: 4, outlier_flag: 1, type: '装配', hand: 'R', desc: '动作B' },
]);
assert.equal(overlappingOutliers.excluded_outlier_duration_s, 6);
assert.equal(overlappingOutliers.observed_ct_average, 4);

const statisticalOutlierCycles = [1, 2, 1, 2, 1, 2].map((goodQty, index) => ({
  cycle_id: `outlier-${index + 1}`,
  cycle_no: index + 1,
  start_ms: index * 20000,
  end_ms: (index + 1) * 20000,
  good_qty: goodQty,
  status: 'normal',
  include_in_stats: 1,
}));
const perPieceActionTimes = [1, 1.1, 0.9, 1, 1.05, 5];
const statisticalOutlierElements = statisticalOutlierCycles.map((cycle, index) => ({
  element_id: `outlier-action-${index + 1}`,
  cycle_id: cycle.cycle_id,
  cycle_action_key: 'same-action',
  seq: 1,
  start_ms: cycle.start_ms + 1000,
  dur_s: perPieceActionTimes[index] * cycle.good_qty,
  std_time: perPieceActionTimes[index] * cycle.good_qty,
  outlier_flag: 0,
  type: '装配',
  hand: 'R',
  desc: '固定零件',
  va_class: 'VA',
}));
const statisticalOutliers = aggregateCycleElements(statisticalOutlierElements, statisticalOutlierCycles);
assert.equal(statisticalOutliers.actions[0].effective_sample_count, 5);
assert.deepEqual(statisticalOutliers.actions[0].statistical_outlier_cycle_numbers, [6]);
assert.deepEqual(statisticalOutliers.actions[0].missing_cycle_numbers, []);
assert.ok(Math.abs(statisticalOutliers.actions[0].std_time - 1.02) < 0.01);
const statisticalOutlierMetrics = computeCycleMetrics(statisticalOutlierCycles, statisticalOutlierElements);
assert.equal(statisticalOutlierMetrics.statistical_outlier_element_count, 1);
assert.equal(statisticalOutlierMetrics.excluded_outlier_duration_s, 10);
assert.equal(statisticalOutlierMetrics.observed_ct_average, 12.22);
const outlierTemplateCycles = statisticalOutlierCycles.map((cycle) => ({
  ...cycle,
  cycle_template_id: 'outlier-template',
}));
const outlierTemplateElements = statisticalOutlierElements.map((element) => ({
  ...element,
  template_element_id: 'outlier-template-action',
}));
const outlierTemplateCoverage = aggregateCycleElements(
  outlierTemplateElements,
  outlierTemplateCycles,
  [{
    cycle_template_id: 'outlier-template',
    template_element_id: 'outlier-template-action',
    cycle_action_key: 'same-action',
    step_no: 1,
    desc: '固定零件',
    type: '装配',
  }],
).template_coverage;
assert.equal(outlierTemplateCoverage.coverage_pct, 5 / 6);
assert.deepEqual(outlierTemplateCoverage.actions[0].missing_cycle_numbers, []);
assert.deepEqual(outlierTemplateCoverage.actions[0].statistical_outlier_cycle_numbers, [6]);

const belowOutlierThreshold = aggregateCycleElements(
  statisticalOutlierElements.slice(0, 4),
  statisticalOutlierCycles.slice(0, 4),
);
assert.equal(belowOutlierThreshold.actions[0].effective_sample_count, 4);
assert.deepEqual(belowOutlierThreshold.actions[0].statistical_outlier_cycle_numbers, []);

const templateCycles = sparseCycles.map((cycle) => ({ ...cycle, cycle_template_id: 'template-1' }));
const templateElements = [
  { element_id: 't-a1-c1', cycle_id: 's1', cycle_action_key: 'template-a1', template_element_id: 't-a1', seq: 1, start_ms: 1000, dur_s: 10, std_time: 10, outlier_flag: 0, type: '装配', hand: 'R', desc: '固定零件', va_class: 'VA' },
  { element_id: 't-a1-c2', cycle_id: 's2', cycle_action_key: 'template-a1', template_element_id: 't-a1', seq: 1, start_ms: 11000, dur_s: 10, std_time: 10, outlier_flag: 0, type: '装配', hand: 'R', desc: '固定零件', va_class: 'VA' },
  { element_id: 't-a1-c3', cycle_id: 's3', cycle_action_key: 'template-a1', template_element_id: 't-a1', seq: 1, start_ms: 21000, dur_s: 10, std_time: 10, outlier_flag: 0, type: '装配', hand: 'R', desc: '固定零件', va_class: 'VA' },
  { element_id: 't-a2-c1', cycle_id: 's1', cycle_action_key: 'template-a2', template_element_id: 't-a2', seq: 2, start_ms: 3000, dur_s: 9, std_time: 9, outlier_flag: 0, type: '检查', hand: 'R', desc: '抽样检查', va_class: 'RNVA' },
  { element_id: 't-variant', cycle_id: 's1', cycle_action_key: 'not-in-template', seq: 3, start_ms: 5000, dur_s: 99, std_time: 99, outlier_flag: 0, type: '等待', hand: 'R', desc: '偶发等待', va_class: 'NVA' },
];
const templateActions = [
  { cycle_template_id: 'template-1', template_element_id: 't-a1', cycle_action_key: 'template-a1', step_no: 1, offset_ms: 1000, hand: 'R', type: '装配', desc: '固定零件', va_class: 'VA' },
  { cycle_template_id: 'template-1', template_element_id: 't-a2', cycle_action_key: 'template-a2', step_no: 2, offset_ms: 3000, hand: 'R', type: '检查', desc: '抽样检查', va_class: 'RNVA' },
  { cycle_template_id: 'template-1', template_element_id: 't-missing', cycle_action_key: 'template-missing', step_no: 3, offset_ms: 4000, hand: 'R', type: '移物', desc: '放回量具', va_class: 'RNVA' },
];
const templated = aggregateCycleElements(templateElements, templateCycles, templateActions);
assert.equal(templated.actions.filter((action) => action.counts_toward_standard_ct).length, 2);
assert.equal(templated.actions.find((action) => action.template_element_id === 't-a2').std_time, 9);
assert.equal(templated.actions.find((action) => action.cycle_action_key === 'not-in-template').is_cycle_variation, true);
assert.equal(templated.unobserved_template_actions.length, 1);
assert.deepEqual(templated.unobserved_template_actions[0].missing_cycle_numbers, [1, 2, 3]);
assert.equal(templated.template_coverage.action_count, 3);
assert.equal(templated.template_coverage.coverage_pct, 4 / 9);
assert.deepEqual(
  templated.template_coverage.actions.find((action) => action.template_element_id === 't-missing').missing_cycle_numbers,
  [1, 2, 3],
);
assert.equal(computeCycleMetrics(templateCycles, templateElements, templateActions).standard_ct_average, 19);

const zeroQuantity = computeCycleMetrics([
  { cycle_id: 'zero', start_ms: 0, end_ms: 10000, good_qty: 0, status: 'normal', include_in_stats: 1 },
], []);
assert.equal(zeroQuantity.sample_count, 0);

const periodicCycles = [
  { cycle_id: 'p1', cycle_no: 1, start_ms: 0, end_ms: 10000, good_qty: 1, status: 'normal', include_in_stats: 1 },
  { cycle_id: 'p2', cycle_no: 2, start_ms: 10000, end_ms: 30000, good_qty: 3, status: 'variant', include_in_stats: 1 },
  { cycle_id: 'p3', cycle_no: 3, start_ms: 30000, end_ms: 130000, good_qty: 100, status: 'abnormal', include_in_stats: 1 },
];
const periodicPiece = {
  element_id: 'periodic-piece', activity_kind: 'periodic', frequency_qty: 10, frequency_unit: 'piece',
  dur_s: 10, std_time: 11.5, outlier_flag: 0, type: '其他', hand: 'B', desc: '整理包装箱',
};
const periodicCycle = {
  ...periodicPiece, element_id: 'periodic-cycle', frequency_qty: 2, frequency_unit: 'cycle',
};
const periodicAggregation = aggregateCycleElements([
  ...periodicCycles.slice(0, 2).map((cycle, index) => ({
    element_id: `regular-${index}`, cycle_id: cycle.cycle_id, cycle_action_key: 'regular',
    seq: 1, start_ms: cycle.start_ms, dur_s: 1, std_time: 1.15, outlier_flag: 0,
    type: '装配', hand: 'R', desc: '装配零件', va_class: 'VA',
  })),
  periodicPiece,
  periodicCycle,
], periodicCycles);
assert.equal(periodicAggregation.actions.length, 3);
assert.equal(periodicAggregation.actions[1].std_time, 1.15);
assert.equal(periodicAggregation.actions[1].analysis_dur_s, 1);
assert.equal(periodicAggregation.actions[2].std_time, 2.88);
assert.equal(periodicAggregation.actions[2].analysis_dur_s, 2.5);
assert.equal(computeCycleMetrics(periodicCycles, [
  ...periodicCycles.slice(0, 2).map((cycle, index) => ({
    element_id: `regular-${index}`, cycle_id: cycle.cycle_id, cycle_action_key: 'regular',
    seq: 1, start_ms: cycle.start_ms, dur_s: 1, std_time: 1.15, outlier_flag: 0,
    type: '装配', hand: 'R', desc: '装配零件', va_class: 'VA',
  })),
  periodicPiece,
  periodicCycle,
]).standard_ct_average, 4.61);

// 回归：独立分解（各要素各自随机 cycle_action_key，描述一致）不应使标准 CT 坍缩
const indepCycles = [
  { cycle_id: 'i1', cycle_no: 1, start_ms: 0, end_ms: 10000, good_qty: 1, status: 'normal', include_in_stats: 1 },
  { cycle_id: 'i2', cycle_no: 2, start_ms: 10000, end_ms: 20000, good_qty: 1, status: 'normal', include_in_stats: 1 },
  { cycle_id: 'i3', cycle_no: 3, start_ms: 20000, end_ms: 30000, good_qty: 1, status: 'normal', include_in_stats: 1 },
];
const indepElements = indepCycles.flatMap((cycle, i) => [
  { element_id: `${cycle.cycle_id}-1`, cycle_id: cycle.cycle_id, cycle_action_key: `ik-${i}-1`, seq: 1, start_ms: cycle.start_ms + 1000, dur_s: 5, std_time: 5, outlier_flag: 0, type: '拿取', hand: 'L', desc: '拿取零件', va_class: 'VA' },
  { element_id: `${cycle.cycle_id}-2`, cycle_id: cycle.cycle_id, cycle_action_key: `ik-${i}-2`, seq: 2, start_ms: cycle.start_ms + 6000, dur_s: 8, std_time: 8, outlier_flag: 0, type: '放置', hand: 'L', desc: '放置零件', va_class: 'VA' },
]);
const indepAgg = aggregateCycleElements(indepElements, indepCycles);
assert.equal(indepAgg.actions.length, 2, '独立分解应聚合为 2 个基准动作');
assert.equal(indepAgg.actions.filter((action) => action.is_cycle_variation).length, 0);
assert.equal(indepAgg.actions[0].std_time, 5);
assert.equal(indepAgg.actions[1].std_time, 8);
assert.equal(computeCycleMetrics(indepCycles, indepElements).standard_ct_average, 13);

console.log('Cycle metrics: PASS');
