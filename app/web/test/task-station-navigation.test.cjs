const assert = require('assert');
const os = require('os');
const path = require('path');
const esbuild = require('esbuild');

const output = path.join(os.tmpdir(), `ie-task-station-navigation-${process.pid}.cjs`);
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '../src/task-station-navigation.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: output,
  logLevel: 'silent',
});

try {
  const { buildTaskStationNavigationScope, filterStationsForTask } = require(output);
  const task = {
    task_id: 'task-a',
    task_no: 'DT-2026-001',
    line_id: 'line-1',
    stations: [
      { station_id: 'active-with-analysis', membership_status: 'active', analysis_revisions: [{ bol_version: 1 }] },
      { station_id: 'active-empty', membership_status: 'active', analysis_revisions: [] },
      { station_id: 'withdrawn', membership_status: 'withdrawn', analysis_revisions: [{ bol_version: 1 }] },
    ],
  };
  const scope = buildTaskStationNavigationScope(task);
  assert.strictEqual(scope.taskNo, 'DT-2026-001');
  assert.deepStrictEqual([...scope.stationIds].sort(), ['active-empty', 'active-with-analysis']);
  assert.strictEqual(scope.decomposedStationCount, 1);
  const visible = filterStationsForTask([
    { station_id: 'active-with-analysis', line_id: 'line-1' },
    { station_id: 'active-empty', line_id: 'line-1' },
    { station_id: 'withdrawn', line_id: 'line-1' },
    { station_id: 'not-in-task-same-line', line_id: 'line-1' },
    { station_id: 'other-line', line_id: 'line-2' },
  ], scope);
  assert.deepStrictEqual(visible.map((station) => station.station_id), ['active-with-analysis', 'active-empty']);
  const taskBScope = buildTaskStationNavigationScope({
    task_id: 'task-b',
    task_no: 'DT-2026-002',
    line_id: 'line-1',
    stations: [{ station_id: 'active-empty', membership_status: 'active', analysis_revisions: [] }],
  });
  const taskBVisible = filterStationsForTask([
    { station_id: 'active-with-analysis', line_id: 'line-1' },
    { station_id: 'active-empty', line_id: 'line-1' },
  ], taskBScope);
  assert.deepStrictEqual(taskBVisible.map((station) => station.station_id), ['active-empty']);
  console.log('结果: 4 项通过 / 0 失败');
} finally {
  delete require.cache[require.resolve(output)];
  require('fs').unlinkSync(output);
}
