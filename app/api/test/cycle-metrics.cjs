const assert = require('node:assert/strict');
const {
  aggregateCycleElements,
  computeCycleMetrics,
  requiredCycleSamples,
} = require('../dist/src/modules/elements/cycle-metrics.js');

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
assert.equal(metrics.average_batch_ct, 15);
assert.equal(metrics.observed_ct_average, 10);
assert.equal(metrics.standard_ct_average, 2.67);
assert.equal(metrics.cv, 0);

const highVariationCycles = [
  { cycle_id: 'v1', start_ms: 0, end_ms: 10000, good_qty: 1, status: 'normal', include_in_stats: 1 },
  { cycle_id: 'v2', start_ms: 10000, end_ms: 30000, good_qty: 1, status: 'normal', include_in_stats: 1 },
];
const highVariationMetrics = computeCycleMetrics(highVariationCycles, []);
assert.ok(Math.abs(highVariationMetrics.cv - (Math.sqrt(50) / 15)) < 1e-10);
assert.equal(requiredCycleSamples(metrics, {
  min_cycles: 15,
  cv_threshold: 0.15,
  high_cv_min_cycles: 25,
}), 15);
assert.equal(requiredCycleSamples(highVariationMetrics, {
  min_cycles: 15,
  cv_threshold: 0.15,
  high_cv_min_cycles: 25,
}), 25);

const aggregated = aggregateCycleElements(elements, cycles);
assert.equal(aggregated.representative_cycle.cycle_id, 'c1');
assert.equal(aggregated.total_good_qty, 3);
assert.equal(aggregated.actions.length, 2);
assert.equal(aggregated.actions[0].desc, '拿取零件');
assert.equal(aggregated.actions[0].sample_cycle_count, 2);
assert.equal(aggregated.actions[0].std_time, 2.67);
assert.equal(aggregated.actions[0].dur_s, 2.67);
assert.equal(aggregated.actions[1].is_cycle_variation, true);
assert.equal(aggregated.actions[1].outlier_flag, 1);
assert.equal(aggregated.actions[1].std_time, 0);
assert.deepEqual(aggregated.variations.map((item) => item.kind), ['additional']);

const changed = aggregateCycleElements([
  elements[0],
  { ...elements[1], desc: '拿取另一零件' },
], cycles.slice(0, 2));
assert.equal(changed.actions[0].desc, '拿取零件');
assert.equal(changed.variations[0].kind, 'changed');
assert.equal(changed.variations[0].representative_seq, 1);

const missing = aggregateCycleElements([elements[0]], cycles.slice(0, 2));
assert.equal(missing.variations[0].kind, 'missing');
assert.equal(missing.actions[0].std_time, 1);

const zeroQuantity = computeCycleMetrics([
  { cycle_id: 'zero', start_ms: 0, end_ms: 10000, good_qty: 0, status: 'normal', include_in_stats: 1 },
], []);
assert.equal(zeroQuantity.sample_count, 0);

console.log('Cycle metrics: PASS');
