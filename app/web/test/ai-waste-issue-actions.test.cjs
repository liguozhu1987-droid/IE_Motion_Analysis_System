const assert = require('node:assert/strict');
const path = require('node:path');
const esbuild = require('esbuild');

const built = esbuild.buildSync({
  entryPoints: [path.join(__dirname, '../src/ai-waste-issue-actions.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
});
const mod = { exports: {} };
new Function('module', 'exports', built.outputFiles[0].text)(mod, mod.exports);

const { bulkActionsForIssue } = mod.exports;
const cases = [
  ['review-flagged pending issue', {
    status: '待处理', requires_manual_review: true,
  }, ['confirm_and_transfer', 'reject']],
  ['supported pending issue', {
    status: '待处理', requires_manual_review: false,
  }, ['transfer', 'ignore']],
  ['manually confirmed issue', {
    status: '已复核', requires_manual_review: false,
  }, ['transfer']],
  ['settled issue', {
    status: '已确认', requires_manual_review: false,
  }, []],
];

for (const [label, issue, expected] of cases) {
  assert.deepEqual(bulkActionsForIssue(issue), expected, label);
}

console.log(`AI waste issue actions: PASS (${cases.length} cases)`);
