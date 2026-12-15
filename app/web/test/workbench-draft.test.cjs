const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const esbuild = require('esbuild');

const output = path.join(os.tmpdir(), `ie-workbench-draft-${process.pid}.cjs`);
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '../src/workbench-draft.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: output,
  logLevel: 'silent',
});

try {
  const {
    checkWorkbenchDraftBackupCompatibility,
    clearWorkbenchDraft,
    createWorkbenchDraftBackup,
    listPreviousWorkbenchDrafts,
    parseWorkbenchDraftBackup,
    readWorkbenchDraft,
    writeWorkbenchDraft,
  } = require(output);

  class MemoryStorage {
    values = new Map();
    get length() { return this.values.size; }
    key(index) { return [...this.values.keys()][index] ?? null; }
    getItem(key) { return this.values.get(key) ?? null; }
    setItem(key, value) { this.values.set(key, value); }
    removeItem(key) { this.values.delete(key); }
  }

  const context = { taskId: 'task-1', stationId: 'station-1', segmentId: 'segment-1' };
  const element = {
    key: 'el-1', seq: 1, start_ms: 0, dur_s: 2, hand: 'R', type: '装配', desc: '装配零件',
    va_class: 'VA', va_reason: '', outlier_flag: 0, outlier_reason: '', rating: 1, allowance: 0.15,
  };
  const cycle = {
    cycle_id: 'cycle-1', cycle_no: 1, good_qty: 1, start_ms: 0, end_ms: 3000,
    status: 'normal', include_in_stats: true, reason: '',
  };
  const draft = (stationVersion, desc) => ({
    v: 1, stationVersion, savedAt: '2026-12-12T10:00:00.000Z',
    elements: [{ ...element, desc }], cycles: 3, cv: 0.1,
    cycle_observations: [cycle], sample_override_reason: '',
  });

  const storage = new MemoryStorage();
  assert.equal(writeWorkbenchDraft(storage, context, draft(1, '旧版本动作')), 'saved');
  assert.equal(writeWorkbenchDraft(storage, context, draft(2, '新版本动作')), 'saved');
  assert.equal(readWorkbenchDraft(storage, context, 2).elements[0].desc, '新版本动作');
  assert.deepEqual(listPreviousWorkbenchDrafts(storage, context, 2).map((item) => item.stationVersion), [1]);
  assert.equal(clearWorkbenchDraft(storage, context, 2), true);
  assert.equal(readWorkbenchDraft(storage, context, 2), null);
  assert.equal(readWorkbenchDraft(storage, context, 1).elements[0].desc, '旧版本动作');

  const backup = createWorkbenchDraftBackup(context, '焊接作业段', draft(2, '当前动作'), [
    draft(1, '旧版本动作'),
  ]);
  const parsed = parseWorkbenchDraftBackup(JSON.stringify(backup));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.backup.draft.elements[0].desc, '当前动作');
  assert.equal(parsed.backup.previousVersions[0].stationVersion, 1);
  assert.deepEqual(checkWorkbenchDraftBackupCompatibility(backup, context, 2), { ok: true });
  assert.equal(checkWorkbenchDraftBackupCompatibility(backup, { ...context, taskId: 'other' }, 2).reason, 'context-mismatch');
  assert.equal(checkWorkbenchDraftBackupCompatibility(backup, context, 3).reason, 'version-mismatch');
  assert.equal(parseWorkbenchDraftBackup('{').reason, 'invalid-json');
  assert.equal(parseWorkbenchDraftBackup('{"format":"other","v":1}').reason, 'invalid-format');
  assert.equal(parseWorkbenchDraftBackup(' '.repeat(10_000_001)).reason, 'too-large');
  const malformed = { ...backup, draft: { ...backup.draft, elements: [{ key: 'incomplete' }] } };
  assert.equal(parseWorkbenchDraftBackup(JSON.stringify(malformed)).reason, 'invalid-data');

  const oversized = draft(3, 'x'.repeat(900_001));
  assert.equal(writeWorkbenchDraft(storage, context, oversized), 'too-large');

  const unavailableStorage = new Proxy(new MemoryStorage(), {
    get(target, property) {
      if (property === 'setItem') return () => { throw new Error('quota'); };
      return Reflect.get(target, property);
    },
  });
  assert.equal(writeWorkbenchDraft(unavailableStorage, context, draft(4, '保存失败')), 'unavailable');

  const legacyContext = { taskId: 'legacy-task', stationId: 'station-1', segmentId: 'segment-1' };
  const legacyKey = `ie-wb-draft:${encodeURIComponent(legacyContext.taskId)}:${legacyContext.stationId}:segment:${legacyContext.segmentId}`;
  const legacyStorage = new MemoryStorage();
  legacyStorage.setItem(legacyKey, JSON.stringify(draft(7, '旧格式草稿')));
  assert.equal(readWorkbenchDraft(legacyStorage, legacyContext, 7).elements[0].desc, '旧格式草稿');
  assert.equal(writeWorkbenchDraft(legacyStorage, legacyContext, draft(7, '迁移保存')), 'saved');
  assert.equal(legacyStorage.getItem(legacyKey), null);
  assert.equal(readWorkbenchDraft(legacyStorage, legacyContext, 7).elements[0].desc, '迁移保存');
  legacyStorage.setItem(legacyKey, JSON.stringify(draft(6, '较旧版本')));
  assert.equal(readWorkbenchDraft(legacyStorage, legacyContext, 7).elements[0].desc, '迁移保存');
  assert.deepEqual(listPreviousWorkbenchDrafts(legacyStorage, legacyContext, 7).map((item) => item.stationVersion), [6]);

  console.log('PASS: workbench drafts are version-isolated and JSON backups are validated');
} finally {
  require('node:fs').rmSync(output, { force: true });
}
