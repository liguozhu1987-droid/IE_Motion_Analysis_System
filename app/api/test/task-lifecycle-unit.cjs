const assert = require('node:assert/strict');
const { taskCompletionBlockers, taskTransition } = require('../dist/src/modules/decomposition-tasks/task-lifecycle.js');

assert.deepEqual(taskTransition('draft', 'start'), { from: 'draft', to: 'active' });
assert.deepEqual(taskTransition('active', 'complete'), { from: 'active', to: 'closed' });
assert.deepEqual(taskTransition('closed', 'archive'), { from: 'closed', to: 'archived' });
assert.equal(taskTransition('archived', 'start'), null);
assert.equal(taskTransition('active', 'archive'), null);

assert.deepEqual(taskCompletionBlockers([
  { case_id: 'pending', status: 'pending' },
  { case_id: 'unverified', status: 'accepted', verified_at: null, improvement_status: '已完成' },
  { case_id: 'reject-no-reason', status: 'rejected', reject_reason: ' ' },
  { case_id: 'ignore-no-reason', status: 'ignored', decision_reason: null },
  { case_id: 'deferred', status: 'deferred' },
]), [
  'Case pending 尚未决策',
  'Case unverified 尚未完成实施并验证',
  'Case reject-no-reason 缺少拒绝原因',
  'Case ignore-no-reason 缺少忽略原因',
  'Case deferred 状态「deferred」未被完成规则识别',
]);

assert.deepEqual(taskCompletionBlockers([
  { case_id: 'verified', status: 'accepted', verified_at: '2026-11-24T00:00:00Z', improvement_status: '已验证' },
  { case_id: 'rejected', status: 'rejected', reject_reason: '基于现场条件不适用' },
  { case_id: 'ignored', status: 'ignored', decision_reason: '经复核与本轮范围无关' },
]), []);

console.log('task lifecycle unit tests passed');
