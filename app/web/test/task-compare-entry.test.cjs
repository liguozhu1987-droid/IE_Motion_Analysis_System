const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const appSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.tsx'), 'utf8');
const compareSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'pages', 'ComparePage.tsx'), 'utf8');
const taskSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'pages', 'TaskDetailPage.tsx'), 'utf8');

assert.match(appSource, /task-compare/, 'task comparison route exists');
assert.match(appSource, /<TaskLineScenarioPage taskId=\{route\.id\} \/>/, 'task route renders task-level scenario');
assert.doesNotMatch(compareSource, /LineScenarioComparison|viewSwitcher/, 'station comparison page excludes task scenario component');
assert.match(compareSource, /#\/task-compare\/\$\{encodeURIComponent\(taskId\)\}/, 'station page links to task scenario');
assert.match(taskSource, /#\/task-compare\/\$\{encodeURIComponent\(taskId\)\}/, 'task detail provides task scenario entry');
console.log('PASS: station comparison and task line scenario have separate entries');
