const assert = require('node:assert/strict');
const { AiSuggestService } = require('../dist/src/modules/ai-suggest/ai-suggest.service.js');
const { ImprovementCasesService } = require('../dist/src/modules/improvement-cases/improvement-cases.service.js');

void (async () => {
  const suggestionRow = {
    suggestion_id: 'SUG-1',
    batch_id: 'BATCH-1',
    station_id: 'ST-1',
    tenant_id: 'TENANT-1',
    version: 7,
    element_ids: 'EL-1',
    waste_type: '等待',
    method: 'R',
    action_class: '重排',
    measure: '调整作业顺序',
    eliminate_basis: null,
    est_save_s: 2,
    priority: 50,
    tier: 'P2',
    difficulty: 1,
    verif: 2,
    risk_flags: null,
    status: '待审',
    validation_trace: '[]',
    five_w: null,
  };
  const batch = {
    batch_id: 'BATCH-1',
    station_id: 'ST-1',
    task_id: null,
    element_source: 'manual',
    prompt_version: 'WV-test',
    model: 'test',
  };
  const suggestService = Object.create(AiSuggestService.prototype);
  let batchListQueried = false;
  suggestService.stationRepo = { findOne: async () => ({ station_id: 'ST-1', tenant_id: 'TENANT-1' }) };
  suggestService.taskScope = { resolveCurrent: async () => ({ task_id: 'TASK-1' }) };
  suggestService.suggRepo = { findOne: async () => suggestionRow };
  suggestService.batchRepo = {
    findOne: async () => batch,
    find: async () => { batchListQueried = true; return []; },
  };

  const pending = await suggestService.pendingForCase('ST-1', 'manual', 'TASK-1', 'SUG-1');
  assert.equal(pending.length, 1, 'single adoption loads the referenced suggestion independent of batch task scope');
  assert.equal(pending[0].suggestion_id, 'SUG-1');
  assert.equal(pending[0].task_id, 'TASK-1', 'the destination task remains explicit');
  assert.equal(batchListQueried, false, 'single adoption avoids filtering the source batch out by destination task');

  batch.task_id = 'TASK-OTHER';
  await assert.rejects(
    () => suggestService.pendingForCase('ST-1', 'manual', 'TASK-1', 'SUG-1'),
    /来源任务与当前任务不一致/,
    'a suggestion owned by another task is not adopted across task boundaries',
  );
  batch.task_id = null;

  const promotionService = Object.create(ImprovementCasesService.prototype);
  let createCalled = false;
  promotionService.aiSuggest = {
    pendingForCase: async () => [{
      ...suggestionRow,
      element_ids: ['EL-OLD'],
      version: 7,
    }],
  };
  promotionService.createManyPrepared = async () => {
    createCalled = true;
    return { created: 1, skipped: 0, items: [] };
  };
  await assert.rejects(
    () => promotionService.promoteAiSuggestions(
      { station_id: 'ST-1', name: 'Test station' },
      { task_id: 'TASK-1' },
      7,
      'manual',
      { elements: [{ element_id: 'EL-CURRENT', seq: 1 }], metrics: {} },
      'tester',
      { suggestionId: 'SUG-1' },
    ),
    /引用的要素不在当前任务选定的 v7\/manual 来源线中/,
    'a stale element reference returns a specific conflict',
  );
  assert.equal(createCalled, false, 'a case is not created from unmatched element references');
  console.log('AI suggestion adoption scope and element matching: PASS');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
