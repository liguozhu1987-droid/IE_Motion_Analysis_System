const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const appSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.tsx'), 'utf8');
const compareSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'pages', 'ComparePage.tsx'), 'utf8');
const taskSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'pages', 'TaskDetailPage.tsx'), 'utf8');
const taskScenarioSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'LineScenarioComparison.tsx'), 'utf8');

assert.match(appSource, /task-compare/, 'task comparison route exists');
assert.match(appSource, /<TaskLineScenarioPage taskId=\{route\.id\} \/>/, 'task route renders task-level scenario');
assert.doesNotMatch(compareSource, /LineScenarioComparison|viewSwitcher/, 'station comparison page excludes task scenario component');
assert.doesNotMatch(compareSource, /data\.benefit|年化收益（估算）|收益估算/, 'station comparison does not calculate or display money savings');
assert.match(compareSource, /StationYamazumi|工位山积图（改善前 \/ 后）/, 'station comparison includes before/after Yamazumi');
assert.match(compareSource, /role="region" aria-labelledby="station-yamazumi-table-caption" tabIndex=\{0\}/, 'Yamazumi data table scroll region is keyboard reachable and named');
assert.match(compareSource, /#\/task-compare\/\$\{encodeURIComponent\(taskId\)\}/, 'station page links to task scenario');
assert.match(taskSource, /#\/task-compare\/\$\{encodeURIComponent\(taskId\)\}/, 'task detail provides task scenario entry');
assert.match(taskScenarioSource, /任务级年化收益|result\.benefit\.annual_yuan/, 'task scenario displays the single line-level benefit');
assert.match(taskScenarioSource, /const scenarioVersionLabel = \(origin: 'task' \| 'original', version: number\)/, 'task scenario distinguishes original BOL baseline version labels');
assert.match(taskScenarioSource, /沿用\{station\.baseline_origin === 'original' \? '原BOL' : '任务基线'\}/, 'task scenario selection explains when a station reuses original BOL');
assert.match(taskScenarioSource, /defaultScenarioVersion[\s\S]*station\.available_versions\.reduce/, 'task scenario defaults to each station’s latest available version');
assert.match(taskScenarioSource, /默认采用最新复测版；未变化工位请切回“沿用基线”/, 'task scenario explains the automatic after-version default');
console.log('PASS: station comparison has a Yamazumi chart and defers money savings to task scenarios');
