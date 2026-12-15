const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const esbuild = require('esbuild');

const output = path.join(os.tmpdir(), `ie-task-station-navigation-${process.pid}.cjs`);
const breadcrumbOutput = path.join(__dirname, `.ie-task-station-breadcrumb-${process.pid}.cjs`);
const stationTabsOutput = path.join(__dirname, `.ie-task-station-tabs-${process.pid}.cjs`);
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '../src/task-station-navigation.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: output,
  logLevel: 'silent',
});
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '../src/components/Breadcrumb.tsx')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: breadcrumbOutput,
  external: ['react', 'react-dom', 'react/jsx-runtime'],
  jsx: 'automatic',
  logLevel: 'silent',
});
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '../src/components/StationTabs.tsx')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: stationTabsOutput,
  external: ['react', 'react-dom', 'react/jsx-runtime'],
  jsx: 'automatic',
  logLevel: 'silent',
});

try {
  const {
    buildTaskStationNavigationScope,
    filterStationsForTask,
    getTaskStationNavigationScopeKey,
  } = require(output);
  assert.notStrictEqual(
    getTaskStationNavigationScopeKey('task-a', 'task-detail'),
    getTaskStationNavigationScopeKey('task-a', 'workbench'),
  );
  assert.strictEqual(getTaskStationNavigationScopeKey('', 'workbench'), '');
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
  const appSource = fs.readFileSync(path.join(__dirname, '../src/App.tsx'), 'utf8');
  const taskDetailSource = fs.readFileSync(path.join(__dirname, '../src/pages/TaskDetailPage.tsx'), 'utf8');
  const modeSelectStart = taskDetailSource.indexOf('作业模式`');
  const modeSelectEnd = taskDetailSource.indexOf('</select>', modeSelectStart);
  assert.ok(modeSelectStart >= 0 && modeSelectEnd > modeSelectStart, 'task operation-mode selector should exist');
  const modeSelectSource = taskDetailSource.slice(modeSelectStart, modeSelectEnd);
  assert.match(modeSelectSource, /setPendingOperationModes/);
  assert.doesNotMatch(modeSelectSource, /updateStationOperationMode/, 'changing the selector must not submit immediately');
  assert.match(taskDetailSource, /onClick=\{\(\) => void updateStationOperationMode\(link\.station_id, link\.bol_version, pendingMode\)\}/);
  assert.match(taskDetailSource, /task-error-inline" role="alert"/);
  const taskReturnLink = appSource.match(
    /route\.page === 'workbench' && routeTaskId && \([\s\S]*?\n\s*\)/,
  )?.[0] ?? '';
  assert.match(taskReturnLink, /href=\{`#\/tasks\/\$\{encodeURIComponent\(routeTaskId\)\}`\}/);
  assert.match(taskReturnLink, /className="btn ghost sm station-task-return"/);
  assert.match(taskReturnLink, /aria-label="返回任务详情"/);
  assert.match(taskReturnLink, /<span aria-hidden="true">←<\/span> 任务/);
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const { default: Breadcrumb } = require(breadcrumbOutput);
  const { default: StationTabs } = require(stationTabsOutput);
  const station = { station_id: 'station-a', name: 'PDF焊接工位' };
  const breadcrumbProps = {
    lineId: 'CCRW1',
    station,
    sameLineStations: [station],
    onSwitchStation: () => {},
    homeHash: '#/my-workbench',
    homeLabel: '我的工作台',
  };
  const workbenchBreadcrumb = renderToStaticMarkup(
    React.createElement(Breadcrumb, { ...breadcrumbProps, page: 'workbench' }),
  );
  assert.match(workbenchBreadcrumb, /PDF焊接工位<\/span><\/nav>$/);
  assert.doesNotMatch(workbenchBreadcrumb, /分解工作台/);
  const analysisBreadcrumb = renderToStaticMarkup(
    React.createElement(Breadcrumb, { ...breadcrumbProps, page: 'analysis' }),
  );
  assert.match(analysisBreadcrumb, /<b>分析结果<\/b>/);
  const workbenchTabs = renderToStaticMarkup(
    React.createElement(StationTabs, {
      stationId: station.station_id,
      active: 'workbench',
      currentPage: 'workbench',
    }),
  );
  assert.match(workbenchTabs, /class="on"[^>]*aria-current="page"/);
  const diffTabs = renderToStaticMarkup(
    React.createElement(StationTabs, { stationId: station.station_id, active: 'workbench' }),
  );
  assert.doesNotMatch(diffTabs, /aria-current="page"/);
  console.log('结果: 8 项通过 / 0 失败');
} finally {
  delete require.cache[require.resolve(output)];
  require('fs').unlinkSync(output);
  delete require.cache[require.resolve(breadcrumbOutput)];
  require('fs').unlinkSync(breadcrumbOutput);
  delete require.cache[require.resolve(stationTabsOutput)];
  require('fs').unlinkSync(stationTabsOutput);
}
