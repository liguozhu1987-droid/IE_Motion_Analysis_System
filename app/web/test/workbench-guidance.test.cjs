const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const esbuild = require('esbuild');

const output = path.join(os.tmpdir(), `ie-workbench-guidance-${process.pid}.cjs`);
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '../src/workbench-guidance.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: output,
  logLevel: 'silent',
});

try {
  const {
    getWorkbenchGuidance,
    readWorkbenchModePreference,
    writeWorkbenchModePreference,
  } = require(output);
  assert.deepEqual(readWorkbenchModePreference(() => 'guided'), {
    mode: 'guided', persistenceAvailable: true,
  });
  assert.deepEqual(readWorkbenchModePreference(() => null), {
    mode: 'efficient', persistenceAvailable: true,
  });
  assert.deepEqual(readWorkbenchModePreference(() => { throw new Error('storage blocked'); }), {
    mode: 'efficient', persistenceAvailable: false,
  });
  let savedMode = '';
  assert.equal(writeWorkbenchModePreference('guided', (value) => { savedMode = value; }), true);
  assert.equal(savedMode, 'guided');
  assert.equal(writeWorkbenchModePreference('efficient', () => { throw new Error('storage blocked'); }), false);

  const base = {
    canWrite: true,
    hasVideo: true,
    cycleCount: 1,
    actionCount: 1,
    sampleStatus: 'met',
    sampleCount: 3,
    requiredCount: 3,
    remainingCount: 0,
  };

  assert.equal(getWorkbenchGuidance({ ...base, canWrite: false }).step, 0);
  assert.equal(getWorkbenchGuidance({ ...base, hasVideo: false }).step, 1);
  assert.equal(getWorkbenchGuidance({ ...base, cycleCount: 0 }).step, 2);
  assert.equal(getWorkbenchGuidance({ ...base, actionCount: 0 }).step, 3);
  const insufficient = getWorkbenchGuidance({
    ...base, sampleStatus: 'insufficient', sampleCount: 1, requiredCount: 3, remainingCount: 2,
  });
  assert.equal(insufficient.step, 4);
  assert.match(insufficient.detail, /再纳入 2 个有效循环/);
  assert.equal(getWorkbenchGuidance({ ...base, sampleStatus: 'unknown' }).step, 4);
  assert.match(getWorkbenchGuidance({ ...base, sampleStatus: 'unknown' }).detail, /提交校验结果/);
  assert.equal(getWorkbenchGuidance({ ...base, sampleStatus: 'invalid' }).step, 4);
  assert.equal(getWorkbenchGuidance(base).step, 5);
  console.log('Workbench novice guidance: PASS');
} finally {
  delete require.cache[require.resolve(output)];
  fs.unlinkSync(output);
}
