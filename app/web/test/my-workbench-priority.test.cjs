const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'pages', 'MyWorkbenchPage.tsx'), 'utf8');

assert.doesNotMatch(source, /recentTodoWindowMs|Date\.now\(\)/, 'priority list does not exclude older tasks by creation date');
assert.match(source, /task\.last_activity_at \?\? task\.created_at/, 'priority list falls back to creation date when no activity is recorded');
assert.match(source, /sort\(\(a, b\) => activityTime\(b\) - activityTime\(a\)\)/, 'priority tasks use latest activity ordering');
assert.match(source, /slice\(0, 2\)/, 'priority list is capped at two tasks');
assert.match(source, /task\.status === 'active' \|\| task\.status === 'draft'/, 'priority list excludes completed and archived tasks');
assert.match(source, /按最近编辑排序 · 最多 2 项/, 'priority section communicates the sort and cap');
assert.doesNotMatch(source, /slice\(0, 5\)/, 'old five-item priority cap is removed');
console.log('PASS: workbench priorities are ordered by latest activity and capped at two');
