const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const esbuild = require('esbuild');

const output = path.join(os.tmpdir(), `ie-workbench-timeline-edit-${process.pid}.cjs`);
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '../src/workbench-timeline-edit.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: output,
  logLevel: 'silent',
});

const action = (key, start_ms, dur_s, overrides = {}) => ({
  key, seq: 1, start_ms, dur_s, hand: 'R', cycle_id: 'c1', ...overrides,
});

try {
  const {
    rippleResizeEnd, rippleInsert, rippleDelete,
    shiftMachineIntervalForStartChange, shiftMachineIntervalsForMovedElements,
    syncMachineIntervalWithActionEdit, previousMachineDescription,
  } = require(output);

  const machineDescriptionHistory = [
    action('attached-machine', 0, 1, {
      machine_enabled: true, machine_desc: '上一道并行设备作业',
    }),
    action('person-only', 1000, 1),
    action('standalone-machine', 2000, 1, {
      actor_kind: 'machine', desc: '最近一次独立设备作业',
    }),
    action('periodic-machine', 2500, 1, {
      actor_kind: 'machine', activity_kind: 'periodic', desc: '周期作业不应沿用',
    }),
    action('current', 3000, 1),
    action('future-machine', 4000, 1, {
      actor_kind: 'machine', desc: '未来作业不应沿用',
    }),
  ];
  assert.equal(previousMachineDescription(machineDescriptionHistory, 'current'), '最近一次独立设备作业');
  assert.equal(previousMachineDescription(machineDescriptionHistory, 'person-only'), '上一道并行设备作业');
  assert.equal(previousMachineDescription(machineDescriptionHistory, 'missing'), '');

  const extended = rippleResizeEnd([
    action('a', 0, 1, { hand: 'L' }),
    action('next-opposite-hand', 1000, 2, { hand: 'R' }),
    action('same-hand-later', 3000, 1, { hand: 'L' }),
    action('other-cycle', 1000, 1, { hand: 'R', cycle_id: 'c2' }),
    action('periodic', 1000, 1, { hand: 'R', activity_kind: 'periodic' }),
  ], 'a', 1500, 30, 5000);
  assert.equal(extended.actualEndMs, 1500);
  assert.equal(extended.shiftedCount, 2);
  assert.equal(extended.elements.find((item) => item.key === 'next-opposite-hand').start_ms, 1500);
  assert.equal(extended.elements.find((item) => item.key === 'next-opposite-hand').dur_s, 2);
  assert.equal(extended.elements.find((item) => item.key === 'same-hand-later').start_ms, 3500);
  assert.equal(extended.elements.find((item) => item.key === 'other-cycle').start_ms, 1000);
  assert.equal(extended.elements.find((item) => item.key === 'periodic').start_ms, 1000);

  const equipmentTimeline = [
    action('resize-anchor', 0, 1),
    action('equipment-next', 1000, 1, { machine_start_ms: 1100, machine_end_ms: 1800 }),
  ];
  const equipmentResize = rippleResizeEnd(equipmentTimeline, 'resize-anchor', 1500, 30, 4000);
  const shiftedEquipment = shiftMachineIntervalsForMovedElements(equipmentTimeline, equipmentResize.elements);
  assert.equal(shiftedEquipment.find((item) => item.key === 'equipment-next').start_ms, 1500);
  assert.equal(shiftedEquipment.find((item) => item.key === 'equipment-next').machine_start_ms, 1600);
  assert.equal(shiftedEquipment.find((item) => item.key === 'equipment-next').machine_end_ms, 2300);

  const alignedEquipmentResize = rippleResizeEnd([
    action('aligned', 1000, 1, { machine_start_ms: 1000, machine_end_ms: 2000 }),
  ], 'aligned', 1500, 30, 4000);
  assert.equal(alignedEquipmentResize.actualEndMs, 1500);
  assert.equal(alignedEquipmentResize.machineIntervalSynced, true);
  assert.equal(alignedEquipmentResize.elements[0].machine_start_ms, 1000);
  assert.equal(alignedEquipmentResize.elements[0].machine_end_ms, 1500);

  const alignedActionStartEdit = syncMachineIntervalWithActionEdit(
    action('aligned-start', 1000, 1, { machine_start_ms: 1000, machine_end_ms: 2000 }),
    action('aligned-start', 1200, 0.8, { machine_start_ms: 1000, machine_end_ms: 2000 }),
  );
  assert.equal(alignedActionStartEdit.machine_start_ms, 1200);
  assert.equal(alignedActionStartEdit.machine_end_ms, 2000);

  const alignedActionDurationEdit = syncMachineIntervalWithActionEdit(
    action('aligned-duration', 1000, 1, { machine_start_ms: 1000, machine_end_ms: 2000 }),
    action('aligned-duration', 1000, 1.5, { machine_start_ms: 1000, machine_end_ms: 2000 }),
  );
  assert.equal(alignedActionDurationEdit.machine_start_ms, 1000);
  assert.equal(alignedActionDurationEdit.machine_end_ms, 2500);

  const independentEquipmentResize = rippleResizeEnd([
    action('independent', 1000, 1, { machine_start_ms: 1100, machine_end_ms: 1900 }),
  ], 'independent', 1500, 30, 4000);
  assert.equal(independentEquipmentResize.machineIntervalSynced, false);
  assert.equal(independentEquipmentResize.elements[0].machine_start_ms, 1100);
  assert.equal(independentEquipmentResize.elements[0].machine_end_ms, 1900);
  const independentActionEdit = syncMachineIntervalWithActionEdit(
    action('independent-start', 1000, 1, { machine_start_ms: 1100, machine_end_ms: 1900 }),
    action('independent-start', 1200, 0.8, { machine_start_ms: 1100, machine_end_ms: 1900 }),
  );
  assert.equal(independentActionEdit.machine_start_ms, 1100);
  assert.equal(independentActionEdit.machine_end_ms, 1900);

  const manuallyMovedEquipment = shiftMachineIntervalForStartChange(
    action('manual-move', 500, 1, { machine_start_ms: 700, machine_end_ms: 1200 }),
    -200,
  );
  assert.equal(manuallyMovedEquipment.machine_start_ms, 500);
  assert.equal(manuallyMovedEquipment.machine_end_ms, 1000);

  const afterParallel = rippleResizeEnd([
    action('a', 0, 1, { hand: 'L' }),
    action('overlapping-opposite-hand', 900, 2, { hand: 'R' }),
    action('next-after-parallel', 1000, 1, { hand: 'B' }),
  ], 'a', 1200, 30, 4000);
  assert.equal(afterParallel.shiftedCount, 1);
  assert.equal(afterParallel.elements.find((item) => item.key === 'overlapping-opposite-hand').start_ms, 900);
  assert.equal(afterParallel.elements.find((item) => item.key === 'next-after-parallel').start_ms, 1200);

  const gap = rippleResizeEnd([
    action('a', 0, 1),
    action('b', 1200, 1),
    action('c', 2200, 0.5),
  ], 'a', 1500, 30, 4000);
  assert.equal(gap.elements.find((item) => item.key === 'b').start_ms, 1700);
  assert.equal(gap.elements.find((item) => item.key === 'c').start_ms, 2700);
  assert.equal(gap.elements.find((item) => item.key === 'b').dur_s, 1);

  const shortened = rippleResizeEnd([
    action('a', 0, 1.5),
    action('b', 1700, 1),
    action('c', 2700, 0.5),
  ], 'a', 1200, 30, 4000);
  assert.equal(shortened.actualEndMs, 1200);
  assert.equal(shortened.elements.find((item) => item.key === 'b').start_ms, 1400);
  assert.equal(shortened.elements.find((item) => item.key === 'c').start_ms, 2400);
  assert.equal(shortened.elements.find((item) => item.key === 'b').dur_s, 1);

  const clamped = rippleResizeEnd([
    action('a', 0, 1),
    action('b', 1000, 1),
    action('c', 2000, 1),
  ], 'a', 2000, 30, 3500);
  assert.equal(clamped.actualEndMs, 1500);
  assert.equal(clamped.elements.find((item) => item.key === 'b').start_ms, 1500);
  assert.equal(clamped.elements.find((item) => item.key === 'b').dur_s, 1);
  assert.equal(clamped.elements.find((item) => item.key === 'c').start_ms, 2500);
  assert.equal(clamped.cycleEndClamped, true);

  const items = [
    action('anchor', 0, 1),
    action('next-r', 1000, 1),
    action('next-l', 1000, 0.5, { hand: 'L' }),
    action('other-cycle', 1000, 1, { cycle_id: 'c2' }),
    action('periodic', 1000, 1, { activity_kind: 'periodic' }),
  ];
  const inserted = action('new', 1000, 0.5);
  const insertedResult = rippleInsert(items, 'anchor', inserted, 3000);
  assert.ok(insertedResult);
  assert.equal(insertedResult.shiftedCount, 2);
  assert.equal(insertedResult.elements.find((item) => item.key === 'next-r').start_ms, 1500);
  assert.equal(insertedResult.elements.find((item) => item.key === 'next-l').start_ms, 1500);
  assert.equal(insertedResult.elements.find((item) => item.key === 'other-cycle').start_ms, 1000);
  assert.equal(insertedResult.elements.find((item) => item.key === 'periodic').start_ms, 1000);
  assert.equal(rippleInsert(items, 'anchor', inserted, 1400), null);

  const machineOnlyItems = [
    action('machine-anchor', 0, 1, { actor_kind: 'machine' }),
    action('machine-next', 1000, 1, { actor_kind: 'machine' }),
  ];
  assert.equal(
    rippleInsert(
      machineOnlyItems,
      'machine-anchor',
      action('machine-default', 1000, 1, { actor_kind: 'machine' }),
      4000,
    ),
    null,
  );
  const firstMachineInsert = rippleInsert(
    machineOnlyItems,
    'machine-anchor',
    action('machine-new-1', 1000, 1, { actor_kind: 'machine' }),
    4000,
    true,
  );
  assert.ok(firstMachineInsert);
  assert.equal(firstMachineInsert.elements.find((item) => item.key === 'machine-next').start_ms, 2000);
  const secondMachineInsert = rippleInsert(
    firstMachineInsert.elements,
    'machine-new-1',
    action('machine-new-2', 2000, 1, { actor_kind: 'machine' }),
    4000,
    true,
  );
  assert.ok(secondMachineInsert);
  assert.equal(secondMachineInsert.elements.find((item) => item.key === 'machine-next').start_ms, 3000);
  assert.equal(
    rippleInsert(
      secondMachineInsert.elements,
      'machine-new-2',
      action('machine-new-3', 3000, 1, { actor_kind: 'machine' }),
      4000,
      true,
    ),
    null,
  );

  const deleted = rippleDelete(items, 'anchor');
  assert.equal(deleted.elements.some((item) => item.key === 'anchor'), false);
  assert.equal(deleted.elements.find((item) => item.key === 'next-r').start_ms, 0);
  assert.equal(deleted.elements.find((item) => item.key === 'next-l').start_ms, 0);
  assert.equal(deleted.elements.find((item) => item.key === 'other-cycle').start_ms, 1000);
  assert.equal(deleted.elements.find((item) => item.key === 'periodic').start_ms, 1000);
  assert.equal(deleted.shifted.length, 2);

  console.log('Workbench timeline edit operations: PASS');
} finally {
  delete require.cache[require.resolve(output)];
  fs.unlinkSync(output);
}
