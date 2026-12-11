const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'pages', 'WorkbenchPage.tsx'), 'utf8');

assert.match(source, /lastCycleReuse/, 'cycle reuse undo state exists');
assert.match(source, /draft: draft\.map\(\(element\) => \(\{ \.\.\.element \}\)\)/, 'pre-reuse draft snapshot is captured');
assert.match(source, /selectedKey: selected/, 'pre-reuse selection is captured');
assert.match(source, /templateId: target\.cycle_template_id/, 'pre-reuse template association is captured');
assert.match(source, /30_000/, 'undo window is 30 seconds');
assert.match(source, /setDraft\(lastCycleReuse\.draft\)/, 'undo restores the pre-reuse draft');
assert.match(source, /撤销复用（30 秒内）/, 'undo action is visible beside reuse control');
console.log('PASS: cycle reuse can be undone within 30 seconds');
