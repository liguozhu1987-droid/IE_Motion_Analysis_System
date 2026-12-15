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
  const {
    assessWorkbenchSampleAdequacy,
    calculateWorkbenchStandardBreakdown,
    calculateWorkbenchStationBreakdown,
    effectiveWorkbenchCycles,
    parseWorkbenchCycleSamplePolicy,
  } = require(output);
  const policy = parseWorkbenchCycleSamplePolicy({
    min_cycles: 3, cv_threshold: 0.15, high_cv_min_cycles: 3,
  });
  assert.deepEqual(policy, { min_cycles: 3, cv_threshold: 0.15, high_cv_min_cycles: 3 });
  assert.equal(parseWorkbenchCycleSamplePolicy({
    min_cycles: 0, cv_threshold: 0.15, high_cv_min_cycles: 3,
  }), null);
  assert.equal(effectiveWorkbenchCycles([
    { include_in_stats: true, good_qty: 1 },
    { include_in_stats: true, good_qty: 0 },
    { include_in_stats: false, good_qty: 1 },
  ]).length, 1, 'excluded or zero-output cycles are not effective samples');
  assert.deepEqual(assessWorkbenchSampleAdequacy(0, null, policy), {
    status: 'insufficient', sampleCount: 0, requiredCount: 3, remainingCount: 3,
  });
  assert.deepEqual(assessWorkbenchSampleAdequacy(1, null, policy), {
    status: 'insufficient', sampleCount: 1, requiredCount: 3, remainingCount: 2,
  });
  assert.deepEqual(assessWorkbenchSampleAdequacy(3, null, policy), {
    status: 'met', sampleCount: 3, requiredCount: 3, remainingCount: 0,
  });
  const variablePolicy = { min_cycles: 3, cv_threshold: 0.15, high_cv_min_cycles: 5 };
  assert.equal(assessWorkbenchSampleAdequacy(3, 0.16, variablePolicy).requiredCount, 5);
  assert.equal(assessWorkbenchSampleAdequacy(3, 0.15, variablePolicy).requiredCount, 3);
  assert.equal(assessWorkbenchSampleAdequacy(1.5, 0.1, policy).status, 'invalid');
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

  // 回归：独立分解（每个要素各自随机 cycle_action_key，描述一致）不应使标准 CT 坍缩
  const indepCycles = [1, 2, 3].map((i) => ({
    cycle_id: `indep-c${i}`, cycle_no: i, start_ms: (i - 1) * 40000,
    good_qty: 1, status: 'normal', include_in_stats: true,
  }));
  const indepActions = indepCycles.flatMap((c, i) => [
    { key: `${c.cycle_id}-1`, cycle_id: c.cycle_id, cycle_action_key: `key-${i}-1`, seq: 1, start_ms: c.start_ms + 1000, dur_s: 5, rating: 1, allowance: 0, hand: 'R', type: '拿取', desc: '拿取遮阳布', va_class: 'VA', outlier_flag: 0 },
    { key: `${c.cycle_id}-2`, cycle_id: c.cycle_id, cycle_action_key: `key-${i}-2`, seq: 2, start_ms: c.start_ms + 6000, dur_s: 8, rating: 1, allowance: 0, hand: 'R', type: '放置', desc: '放置遮阳布', va_class: 'VA', outlier_flag: 0 },
  ]);
  const indepResult = calculateWorkbenchStandardBreakdown(indepCycles, indepActions, []);
  assert.ok(Math.abs(indepResult.ct - 13) < 0.01, `独立分解 CT 应≈13，实际 ${indepResult.ct}`);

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

  const machineParallelResult = calculateWorkbenchStandardBreakdown([
    { cycle_id: 'machine-c1', cycle_no: 1, start_ms: 0, end_ms: 15000, good_qty: 2, status: 'normal', include_in_stats: true },
  ], [
    { key: 'person', cycle_id: 'machine-c1', seq: 1, start_ms: 1000, dur_s: 8, rating: 1, allowance: 0, hand: 'R', type: '装配', desc: '固定零件', va_class: 'VA', outlier_flag: 0 },
    { key: 'machine-a', actor_kind: 'machine', cycle_id: 'machine-c1', seq: 2, start_ms: 1000, dur_s: 8, rating: 1, allowance: 0, hand: 'B', type: '机器自动', desc: '设备压合', va_class: 'NVA', outlier_flag: 0 },
    { key: 'machine-b', actor_kind: 'machine', cycle_id: 'machine-c1', seq: 3, start_ms: 5000, dur_s: 8, rating: 1, allowance: 0, hand: 'B', type: '机器自动', desc: '设备压合', va_class: 'NVA', outlier_flag: 0 },
  ], []);
  assert.equal(machineParallelResult.ct, 4, 'human-machine auxiliary duration does not increase personnel CT');
  assert.equal(machineParallelResult.va, 4, 'machine time is not classified as personnel VA/NVA content');
  const pureMachineResult = calculateWorkbenchStandardBreakdown([
    { cycle_id: 'machine-c1', cycle_no: 1, start_ms: 0, end_ms: 15000, good_qty: 2, status: 'normal', include_in_stats: true },
  ], [
    { key: 'person', cycle_id: 'machine-c1', seq: 1, start_ms: 1000, dur_s: 8, rating: 1, allowance: 0, hand: 'R', type: '装配', desc: '固定零件', va_class: 'VA', outlier_flag: 0 },
    { key: 'machine-a', actor_kind: 'machine', cycle_id: 'machine-c1', seq: 2, start_ms: 1000, dur_s: 2, rating: 1, allowance: 0, hand: 'B', type: '机器自动', desc: '设备上料', va_class: 'NVA', outlier_flag: 0 },
    { key: 'machine-b', actor_kind: 'machine', cycle_id: 'machine-c1', seq: 3, start_ms: 5000, dur_s: 4, rating: 1, allowance: 0, hand: 'B', type: '机器自动', desc: '设备压合', va_class: 'VA', outlier_flag: 0 },
    { key: 'machine-c', actor_kind: 'machine', cycle_id: 'machine-c1', seq: 4, start_ms: 9000, dur_s: 6, rating: 1, allowance: 0, hand: 'B', type: '机器自动', desc: '设备检查[VA改判|原:RNVA|新:NVA]', va_class: 'NVA', outlier_flag: 0 },
  ], [], 'machine_only');
  assert.equal(pureMachineResult.ct, 6, 'pure machine CT is interval union normalized by good quantity');
  assert.equal(pureMachineResult.va, 2);
  assert.equal(pureMachineResult.rnva, 1, 'legacy unmarked machine NVA uses the old default RNVA category');
  assert.equal(pureMachineResult.nva, 3, 'explicit machine classification remains NVA');
  assert.equal(pureMachineResult.va + pureMachineResult.rnva + pureMachineResult.nva, pureMachineResult.ct);

  const segmentAction = (key, hand, dur_s, va_class, rated, outlier_flag = 0) => ({
    key, seq: 1, start_ms: 0, dur_s, rating: 1, allowance: 0,
    hand, type: '装配', desc: key, va_class, outlier_flag, rated,
  });
  const stationResult = calculateWorkbenchStationBreakdown([
    {
      include_in_ct: true, cycles: [], templates: [],
      elements: [segmentAction('included-va', 'L', 2, 'VA', 'hand')],
    },
    {
      include_in_ct: 1, cycles: [], templates: [],
      elements: [segmentAction('included-rnva', 'R', 3, 'RNVA', undefined)],
    },
    {
      include_in_ct: false, cycles: [], templates: [],
      elements: [segmentAction('excluded-nva', 'B', 100, 'NVA', undefined, 1)],
    },
  ]);
  assert.deepEqual(stationResult, {
    ct: 5, va: 2, rnva: 3, nva: 0, outliers: 1,
    elementCount: 3, unratedCount: 1, vaPct: 40,
    handCount: { L: 1, R: 1, B: 1 },
  });
  const machineStationResult = calculateWorkbenchStationBreakdown([{
    include_in_ct: true, cycles: [], templates: [],
    operation_mode: 'machine_only',
    elements: [
      segmentAction('person-action', 'L', 2, 'VA', undefined),
      { ...segmentAction('machine-action', 'B', 5, 'NVA', undefined), actor_kind: 'machine', type: '机器自动' },
    ],
  }]);
  assert.equal(machineStationResult.ct, 5);
  assert.equal(machineStationResult.rnva, 5, 'legacy machine NVA is reclassified to RNVA');
  assert.equal(machineStationResult.unratedCount, 1, 'machine actions are excluded from personnel rating counts');
  assert.deepEqual(machineStationResult.handCount, { L: 1, R: 0, B: 0 }, 'machine主体 is not counted as a hand');
  console.log('Workbench cycle metrics: PASS');
} finally {
  delete require.cache[require.resolve(output)];
  fs.unlinkSync(output);
}
