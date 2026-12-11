const assert = require('node:assert/strict');
const { summarizeLineScenario } = require('../dist/src/modules/compare/line-scenario-engine');

const row = (station, status, before, after) => ({
  station_id: station,
  station_code: station,
  station_name: station,
  seq_no: 1,
  baseline_version: 1,
  after_version: status === 'reused' ? 1 : 2,
  status,
  before,
  after,
  quality: {
    before: { sample_count: null, outlier_count: 0 },
    after: { sample_count: null, outlier_count: 0 },
  },
  delta_ct: before.ct - after.ct,
  element_comparison: null,
});

const rows = [
  row('A', 'retested',
    { ct: 130, va: 80, rnva: 30, nva: 20 },
    { ct: 90, va: 60, rnva: 20, nva: 10 }),
  row('B', 'reused',
    { ct: 100, va: 50, rnva: 30, nva: 20 },
    { ct: 100, va: 50, rnva: 30, nva: 20 }),
  row('C', 'retested',
    { ct: 80, va: 40, rnva: 20, nva: 20 },
    { ct: 90, va: 45, rnva: 25, nva: 20 }),
];

const result = summarizeLineScenario(rows);
assert.equal(result.before.total_ct_s, 310);
assert.equal(result.after.total_ct_s, 280);
assert.equal(result.before.bottleneck_ct_s, 130);
assert.equal(result.after.bottleneck_ct_s, 100);
assert.equal(result.before.balance_rate, 79.5);
assert.equal(result.after.balance_rate, 93.3);
assert.equal(result.delta.work_content_s, 30);
assert.equal(result.delta.bottleneck_ct_s, 30);
assert.equal(result.delta.balance_rate_pp, 13.8);
assert.equal(result.delta.va_s, -15);
assert.equal(rows[2].delta_ct, -10);
assert.deepEqual(result.coverage, {
  station_count: 3,
  retested_count: 2,
  reused_count: 1,
  retested_pct: 66.7,
});
assert.equal(result.before.bottlenecks[0].station_code, 'A');
assert.equal(result.after.bottlenecks[0].station_code, 'B');

const empty = summarizeLineScenario([]);
assert.equal(empty.before.balance_rate, 0);
assert.equal(empty.after.balance_rate, 0);
assert.equal(empty.coverage.station_count, 0);
console.log('PASS: line scenario summaries preserve bottleneck shifts, reused stations, and negative savings');
