const assert = require('node:assert/strict');
const {
  computeCycleMetrics,
  normalizeCycleElements,
  requiredCycleSamples,
} = require('../dist/src/modules/elements/cycle-metrics.js');

const cycles = [
  { cycle_id: 'c1', start_ms: 0, end_ms: 10000, status: 'normal', include_in_stats: 1 },
  { cycle_id: 'c2', start_ms: 10000, end_ms: 30000, status: 'normal', include_in_stats: 1 },
  { cycle_id: 'c3', start_ms: 30000, end_ms: 50000, status: 'abnormal', include_in_stats: 0 },
];
const elements = [
  { cycle_id: 'c1', std_time: 3, outlier_flag: 0 },
  { cycle_id: 'c2', std_time: 5, outlier_flag: 0 },
  { cycle_id: 'c2', std_time: 99, outlier_flag: 1 },
  { cycle_id: 'c3', std_time: 40, outlier_flag: 0 },
];

const metrics = computeCycleMetrics(cycles, elements);
assert.equal(metrics.sample_count, 2);
assert.equal(metrics.observed_ct_average, 15);
assert.equal(metrics.standard_ct_average, 4);
assert.ok(Math.abs(metrics.cv - (Math.sqrt(50) / 15)) < 1e-10);
assert.equal(requiredCycleSamples(metrics, {
  min_cycles: 15,
  cv_threshold: 0.15,
  high_cv_min_cycles: 25,
}), 25);

const normalized = normalizeCycleElements(elements, cycles);
assert.equal(normalized.length, 3);
assert.equal(normalized.filter((item) => item.outlier_flag === 0)
  .reduce((sum, item) => sum + item.std_time, 0), metrics.standard_ct_average);

console.log('Cycle metrics: PASS');
