const assert = require('node:assert/strict');
const { DataSource } = require('typeorm');
const { Tenant } = require('../dist/src/entities/tenant.entity');
const { Station } = require('../dist/src/entities/station.entity');
const { AiWasteBatch } = require('../dist/src/modules/ai-waste/entities/ai-waste-batch.entity');
const { AiWasteFinding } = require('../dist/src/modules/ai-waste/entities/ai-waste-finding.entity');
const { AiWasteIssue } = require('../dist/src/modules/ai-waste/entities/ai-waste-issue.entity');
const { AiWasteAnalysisSet } = require('../dist/src/modules/ai-waste/entities/ai-waste-analysis-set.entity');
const { AiWasteAnalysisItem } = require('../dist/src/modules/ai-waste/entities/ai-waste-analysis-item.entity');
const { AiWasteService } = require('../dist/src/modules/ai-waste/ai-waste.service');

async function main() {
  const ds = new DataSource({
    type: 'sqlite',
    database: ':memory:',
    entities: [Tenant, Station, AiWasteBatch, AiWasteFinding, AiWasteIssue, AiWasteAnalysisSet, AiWasteAnalysisItem],
    synchronize: true,
  });
  await ds.initialize();
  try {
    await ds.getRepository(Tenant).save({ tenant_id: 'DEFAULT', code: 'DEFAULT', name: 'Test' });
    await ds.getRepository(Station).save({
      station_id: 'ST-ANALYSIS-SET',
      tenant_id: 'DEFAULT',
      line_id: 'LINE-1',
      name: 'Analysis set test',
      version: 1,
    });

    const taskScope = {
      assertWritable: async () => ({ task_id: 'TASK-1' }),
      resolveCurrent: async () => ({ task_id: 'TASK-1' }),
      selectedStationVersion: async () => 1,
    };
    const rules = { getActive: () => ({ json: { triggers: [], mappings: [] } }) };
    const service = new AiWasteService(ds, {}, rules, {}, {}, taskScope);
    const batchRepo = ds.getRepository(AiWasteBatch);
    const addBatch = async (batchId, taskId, version, createdAt) => batchRepo.save({
      batch_id: batchId,
      tenant_id: 'DEFAULT',
      station_id: 'ST-ANALYSIS-SET',
      task_id: taskId,
      version,
      user_id: 'operator',
      status: 'done',
      element_source: 'ai_assisted',
      element_count: 3,
      finding_count: 0,
      issue_count: 0,
      tokens_used: 10,
      model: 'test-model',
      prompt_version: 'WV6',
      created_at: createdAt,
      updated_at: createdAt,
    });

    await addBatch('BATCH-1', 'TASK-1', 1, new Date('2026-01-01T00:00:00Z'));
    await addBatch('BATCH-2', 'TASK-1', 1, new Date('2026-01-02T00:00:00Z'));
    await addBatch('BATCH-OTHER-TASK', 'TASK-2', 1, new Date('2026-01-03T00:00:00Z'));
    await addBatch('BATCH-OTHER-VERSION', 'TASK-1', 2, new Date('2026-01-04T00:00:00Z'));

    const findingRepo = ds.getRepository(AiWasteFinding);
    const addFinding = (id, batchId, version, evidence) => findingRepo.save({
      finding_id: id,
      batch_id: batchId,
      tenant_id: 'DEFAULT',
      station_id: 'ST-ANALYSIS-SET',
      version,
      element_refs: '1',
      waste_type: '动作浪费',
      severity: 1,
      involved_s: 1,
      pct_of_ct: 1,
      evidence,
      origin: 'ai',
      route: 'finding',
    });
    await addFinding('FINDING-1', 'BATCH-1', 1, '第一批原文锚点');
    await addFinding('FINDING-2', 'BATCH-2', 1, '第二批原文锚点');
    await addFinding('FINDING-OTHER-TASK', 'BATCH-OTHER-TASK', 1, '其他任务锚点');
    await addFinding('FINDING-OTHER-VERSION', 'BATCH-OTHER-VERSION', 2, '其他版本锚点');

    const issueId = 'ISSUE-NEEDS-REVIEW';
    await ds.getRepository(AiWasteIssue).save({
      issue_id: issueId,
      batch_id: 'BATCH-2',
      finding_id: null,
      tenant_id: 'DEFAULT',
      station_id: 'ST-ANALYSIS-SET',
      version: 1,
      element_refs: '1',
      waste_type: '动作浪费',
      problem: '需要现场确认的问题',
      ecrs: 'S',
      suggestion: '待复核后再制定措施',
      est_save_s: 0,
      priority: 1,
      tier: 'P3',
      status: '待处理',
      validation_trace: '[]',
      five_w: JSON.stringify({ assessment_status: 'needs_confirmation' }),
      origin: 'ai',
    });

    const created = await service.createAnalysisSet('ST-ANALYSIS-SET', 'operator', 'ai_assisted', 'TASK-1');
    const repeated = await service.createAnalysisSet('ST-ANALYSIS-SET', 'operator', 'ai_assisted', 'TASK-1');
    assert.equal(created.set_id, repeated.set_id, 'same scope should reuse the open analysis set');

    let details = await service.analysisSetDetails('ST-ANALYSIS-SET', created.set_id, 'TASK-1');
    assert.deepEqual(
      details.candidates.map((candidate) => candidate.source_id).sort(),
      ['FINDING-1', 'FINDING-2', issueId].sort(),
      'candidate pool must include same-scope batches and exclude other task/version data',
    );

    details = await service.decideAnalysisSetItem('ST-ANALYSIS-SET', created.set_id, {
      action: 'include', source_type: 'finding', source_id: 'FINDING-1',
    }, 'operator', 'TASK-1');
    const root = details.final_items.find((item) => item.source_id === 'FINDING-1');
    assert(root, 'first candidate should be included');

    details = await service.decideAnalysisSetItem('ST-ANALYSIS-SET', created.set_id, {
      action: 'merge', source_type: 'finding', source_id: 'FINDING-2', canonical_item_id: root.item_id,
    }, 'operator', 'TASK-1');
    assert.equal(details.final_items[0].source_count, 2, 'manual merge should preserve both source records');

    await assert.rejects(
      service.decideAnalysisSetItem('ST-ANALYSIS-SET', created.set_id, {
        action: 'include', source_type: 'issue', source_id: issueId,
      }, 'operator', 'TASK-1'),
      /先完成人工复核/,
      'review-required issues must not enter the final list before review',
    );

    await ds.getRepository(AiWasteIssue).update({ issue_id: issueId }, {
      status: '已复核',
      reviewed_by: 'operator',
      reviewed_at: new Date(),
      validation_trace: JSON.stringify([{ round: 'H', rule: 'H1', verdict: 'confirmed' }]),
    });
    details = await service.decideAnalysisSetItem('ST-ANALYSIS-SET', created.set_id, {
      action: 'include', source_type: 'issue', source_id: issueId,
    }, 'operator', 'TASK-1');
    await service.finalizeAnalysisSet('ST-ANALYSIS-SET', created.set_id, 'operator', 'TASK-1');

    await ds.getRepository(AiWasteIssue).update({ issue_id: issueId }, { problem: '后续修改的原始问题文本' });
    details = await service.analysisSetDetails('ST-ANALYSIS-SET', created.set_id, 'TASK-1');
    const frozen = details.final_items.find((item) => item.source_id === issueId);
    assert.equal(frozen.data.problem, '需要现场确认的问题', 'finalized set must retain its snapshot');
    assert.equal(details.set.status, 'finalized');
    await assert.rejects(
      service.decideAnalysisSetItem('ST-ANALYSIS-SET', created.set_id, {
        action: 'exclude', source_type: 'finding', source_id: 'FINDING-1',
      }, 'operator', 'TASK-1'),
      /已定稿/,
      'finalized sets must be immutable',
    );

    const next = await service.createAnalysisSet('ST-ANALYSIS-SET', 'operator', 'ai_assisted', 'TASK-1');
    assert.notEqual(next.set_id, created.set_id, 'a finalized scope should permit a new analysis set');
    console.log('AI waste analysis set: PASS');
  } finally {
    await ds.destroy();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
