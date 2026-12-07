const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execSync } = require('node:child_process');

const source = path.join(__dirname, 'src', 'workbench-reuse-order.ts');
const built = path.join(os.tmpdir(), `workbench-reuse-order-${process.pid}.cjs`);
const esbuild = path.join(__dirname, '..', 'node_modules', '.bin', 'esbuild.CMD');

try {
  execSync(`"${esbuild}" "${source}" --bundle --platform=node --format=cjs --outfile="${built}" --log-level=error`, {
    stdio: 'inherit',
  });
  const { orderStationReuse } = require(built);
  const candidates = [
    { id: 'cycle-2-step-2', cycleNo: 2, sequence: 2 },
    { id: 'cycle-1-step-2', cycleNo: 1, sequence: 2 },
    { id: 'cycle-1-step-1', cycleNo: 1, sequence: 1 },
    { id: 'cycle-2-step-1', cycleNo: 2, sequence: 1 },
  ];

  assert.deepEqual(orderStationReuse(candidates, null).map((item) => item.id), [
    'cycle-1-step-1', 'cycle-1-step-2', 'cycle-2-step-1', 'cycle-2-step-2',
  ]);
  assert.deepEqual(orderStationReuse(candidates, 'cycle-1-step-1').map((item) => item.id), [
    'cycle-1-step-2', 'cycle-2-step-1', 'cycle-2-step-2', 'cycle-1-step-1',
  ]);
  assert.deepEqual(orderStationReuse(candidates, 'missing').map((item) => item.id), [
    'cycle-1-step-1', 'cycle-1-step-2', 'cycle-2-step-1', 'cycle-2-step-2',
  ]);
  console.log('workbench reuse order tests passed');
} finally {
  if (fs.existsSync(built)) fs.unlinkSync(built);
}
