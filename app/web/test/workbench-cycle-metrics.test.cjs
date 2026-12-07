const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const esbuild = require('esbuild');

const output = path.join(os.tmpdir(), `ie-workbench-cycle-metrics-${process.pid}.cjs`);
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '../src/workbench-cycle-metrics.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: output,
  logLevel: 'silent',
});

try {
  const { calculateWorkbenchStandardBreakdown } = require(output);
  const cycles = [
    { cycle_id: 'c1', cycle_no: 1, start_ms: 0, good_qty: 1, status: 'normal', include_in_stats: true },
    { cycle_id: 'c2', cycle_no: 2, start_ms: 10000, good_qty: 3, status: 'variant', include_in_stats: true },
    { cycle_id: 'c3', cycle_no: 3, start_ms: 30000, good_qty: 100, status: 'abnormal', include_in_stats: true },
  ];
  const result = calculateWorkbenchStandardBreakdown(cycles, [
    {
      key: 'regular-1', cycle_id: 'c1', cycle_action_key: 'regular', seq: 1, start_ms: 1000,
      dur_s: 1, rating: 1, allowance: 0.15, hand: 'R', type: '装配', desc: '装配零件',
      va_class: 'VA', outlier_flag: 0,
    },
    {
      key: 'regular-2', cycle_id: 'c2', cycle_action_key: 'regular', seq: 1, start_ms: 11000,
      dur_s: 1, rating: 1, allowance: 0.15, hand: 'R', type: '装配', desc: '装配零件',
      va_class: 'VA', outlier_flag: 0,
    },
    {
      key: 'periodic-piece', seq: 2, start_ms: 40000, dur_s: 10, rating: 1, allowance: 0.15,
      hand: 'B', type: '其他', desc: '整理包装箱', va_class: 'RNVA', outlier_flag: 0,
      activity_kind: 'periodic', frequency_qty: 10, frequency_unit: 'piece',
    },
    {
      key: 'periodic-cycle', seq: 3, start_ms: 40000, dur_s: 10, rating: 1, allowance: 0.15,
      hand: 'B', type: '其他', desc: '清理工装', va_class: 'NVA', outlier_flag: 0,
      activity_kind: 'periodic', frequency_qty: 2, frequency_unit: 'cycle',
    },
  ], []);

  assert.equal(result.ct, 4.61);
  assert.equal(result.va, 0.58);
  assert.equal(result.rnva, 1.15);
  assert.equal(result.nva, 2.88);

  const outlierCycles = [1, 2, 1, 2, 1, 2].map((goodQty, index) => ({
    cycle_id: `outlier-${index + 1}`,
    cycle_no: index + 1,
    start_ms: index * 20000,
    good_qty: goodQty,
    status: 'normal',
    include_in_stats: true,
  }));
  const perPieceTimes = [1, 1.1, 0.9, 1, 1.05, 5];
  const outlierActions = outlierCycles.map((cycle, index) => ({
    key: `outlier-action-${index + 1}`,
    cycle_id: cycle.cycle_id,
    cycle_action_key: 'same-action',
    seq: 1,
    start_ms: cycle.start_ms + 1000,
    dur_s: perPieceTimes[index] * cycle.good_qty,
    rating: 1,
    allowance: 0.15,
    hand: 'R',
    type: '装配',
    desc: '固定零件',
    va_class: 'VA',
    outlier_flag: 0,
  }));
  const outlierResult = calculateWorkbenchStandardBreakdown(outlierCycles, outlierActions, []);
  assert.equal(outlierResult.outliers, 1);
  assert.ok(Math.abs(outlierResult.ct - 1.17) < 0.01);
  const lowSampleResult = calculateWorkbenchStandardBreakdown(
    outlierCycles.slice(0, 4),
    outlierActions.slice(0, 4),
    [],
  );
  assert.equal(lowSampleResult.outliers, 0);
  console.log('Workbench cycle metrics: PASS');
} finally {
  delete require.cache[require.resolve(output)];
  fs.unlinkSync(output);
}
