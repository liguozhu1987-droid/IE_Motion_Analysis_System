const assert = require('node:assert/strict');
const {
  assertTaskBaselineSelectionEditable,
  assertTaskRevisionUnsubmitted,
} = require('../dist/src/modules/elements/task-revision-guard');

assert.doesNotThrow(() => assertTaskRevisionUnsubmitted(1, {
  elements: 0,
  cycles: 0,
  active_segments: 0,
}));
assert.throws(() => assertTaskRevisionUnsubmitted(1, {
  elements: 1,
  cycles: 0,
  active_segments: 0,
}), /已提交并封存只读/);
assert.throws(() => assertTaskRevisionUnsubmitted(2, {
  elements: 0,
  cycles: 1,
  active_segments: 0,
}), /已提交并封存只读/);
assert.throws(() => assertTaskRevisionUnsubmitted(2, {
  elements: 0,
  cycles: 0,
  active_segments: 1,
}), /已提交并封存只读/);
assert.doesNotThrow(() => assertTaskBaselineSelectionEditable('draft'));
assert.throws(() => assertTaskBaselineSelectionEditable('active'), /分析基线已锁定/);
console.log('PASS: empty revisions accept the first submission; committed task versions and active baselines are immutable');
