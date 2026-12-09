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
  const { rollTimelineEnd, rippleInsert, rippleDelete } = require(output);

  const rolled = rollTimelineEnd([
    action('a', 0, 1, { hand: 'L' }),
    action('next-opposite-hand', 1000, 2, { hand: 'R' }),
    action('same-hand-later', 3000, 1, { hand: 'L' }),
    action('other-cycle', 1000, 1, { hand: 'R', cycle_id: 'c2' }),
    action('periodic', 1000, 1, { hand: 'R', activity_kind: 'periodic' }),
  ], 'a', 1500, 30);
  assert.equal(rolled.actualEndMs, 1500);
  assert.equal(rolled.rolledKey, 'next-opposite-hand');
  assert.equal(rolled.elements.find((item) => item.key === 'next-opposite-hand').start_ms, 1500);
  assert.equal(rolled.elements.find((item) => item.key === 'next-opposite-hand').dur_s, 1.5);
  assert.equal(rolled.elements.find((item) => item.key === 'same-hand-later').start_ms, 3000);
  assert.equal(rolled.elements.find((item) => item.key === 'other-cycle').start_ms, 1000);
  assert.equal(rolled.elements.find((item) => item.key === 'periodic').start_ms, 1000);

  const afterParallel = rollTimelineEnd([
    action('a', 0, 1, { hand: 'L' }),
    action('overlapping-opposite-hand', 900, 2, { hand: 'R' }),
    action('next-after-parallel', 1000, 1, { hand: 'B' }),
  ], 'a', 1200, 30);
  assert.equal(afterParallel.rolledKey, 'next-after-parallel');
  assert.equal(afterParallel.elements.find((item) => item.key === 'overlapping-opposite-hand').start_ms, 900);
  assert.equal(afterParallel.elements.find((item) => item.key === 'next-after-parallel').start_ms, 1200);

  const gap = rollTimelineEnd([action('a', 0, 1), action('b', 1200, 1)], 'a', 800, 30);
  assert.equal(gap.rolledKey, null);
  assert.equal(gap.elements.find((item) => item.key === 'b').start_ms, 1200);

  const parallel = rollTimelineEnd([
    action('a', 0, 1, { hand: 'L' }),
    action('overlapping-opposite-hand', 900, 1, { hand: 'R' }),
  ], 'a', 800, 30);
  assert.equal(parallel.rolledKey, null);
  assert.equal(parallel.elements.find((item) => item.key === 'overlapping-opposite-hand').start_ms, 900);

  const clamped = rollTimelineEnd([action('a', 0, 1), action('b', 1000, 1)], 'a', 2500, 30);
  assert.equal(clamped.actualEndMs, 1970);
  assert.equal(clamped.elements.find((item) => item.key === 'b').start_ms, 1970);
  assert.equal(clamped.elements.find((item) => item.key === 'b').dur_s, 0.03);
  assert.equal(clamped.clamped, true);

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
