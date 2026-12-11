const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'pages', 'MyWorkbenchPage.tsx'), 'utf8');

assert.match(source, /2 \* 24 \* 60 \* 60 \* 1000/, 'priority list uses a two-day window');
assert.match(source, /slice\(0, 2\)/, 'priority list is capped at two tasks');
assert.match(source, /findIndex\(\(candidate\)[\s\S]*candidate\.task\.task_id === item\.task\.task_id/, 'priority list deduplicates tasks');
assert.match(source, /最近 2 天 · 最多 2 项/, 'priority section communicates the window and cap');
assert.doesNotMatch(source, /slice\(0, 5\)/, 'old five-item priority cap is removed');
console.log('PASS: workbench priority list is recent, deduplicated and capped at two');
