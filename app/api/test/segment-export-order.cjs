const assert = require('node:assert/strict');
const path = require('node:path');
const ExcelJS = require('exceljs');

const { VaAnalysisExportService } = require(path.resolve(
  __dirname, '..', 'dist', 'src', 'modules', 'batch-export', 'va-analysis-export.service.js'));
const { LcaAnalysisExportService } = require(path.resolve(
  __dirname, '..', 'dist', 'src', 'modules', 'batch-export', 'lca-analysis-export.service.js'));
const { BolCurrentExportService } = require(path.resolve(
  __dirname, '..', 'dist', 'src', 'modules', 'batch-export', 'bol-current-export.service.js'));

function exportFixture() {
  const task = {
    task_id: 'task-segment-export',
    task_no: 'TASK-SEGMENT-EXPORT',
    name: '分段导出回归',
    status: 'active',
    line_id: 'line-segment-export',
  };
  const links = [{
    tenant_id: 'tenant-1',
    task_id: task.task_id,
    station_id: 'station-segment-export',
    station_code_snapshot: 'S01',
    station_name_snapshot: '测试工位',
    bol_version: 2,
    seq_no: 1,
    membership_status: 'active',
  }];
  const cycles = [
    {
      cycle_id: 'cycle-left',
      station_id: links[0].station_id,
      bol_version: 2,
      segment_id: 'segment-left',
      cycle_no: 1,
      start_ms: 0,
      end_ms: 1000,
      good_qty: 1,
      status: 'normal',
      include_in_stats: 1,
    },
    {
      cycle_id: 'cycle-right',
      station_id: links[0].station_id,
      bol_version: 2,
      segment_id: 'segment-right',
      cycle_no: 1,
      start_ms: 1000,
      end_ms: 2000,
      good_qty: 1,
      status: 'normal',
      include_in_stats: 1,
    },
  ];
  const elements = [
    {
      element_id: 'element-left',
      tenant_id: 'tenant-1',
      task_id: task.task_id,
      station_id: links[0].station_id,
      source: 'manual',
      bol_version: 2,
      segment_id: 'segment-left',
      cycle_id: 'cycle-left',
      cycle_action_key: 'left-action',
      seq: 1,
      start_ms: 0,
      type: '装配',
      desc: '第一段动作',
      hand: 'B',
      dur_s: 1,
      std_time: 1,
      rating: 1,
      allowance: 0.15,
      va_class: 'VA',
      outlier_flag: 0,
    },
    {
      element_id: 'element-right',
      tenant_id: 'tenant-1',
      task_id: task.task_id,
      station_id: links[0].station_id,
      source: 'manual',
      bol_version: 2,
      segment_id: 'segment-right',
      cycle_id: 'cycle-right',
      cycle_action_key: 'right-action',
      seq: 1,
      start_ms: 1000,
      type: '装配',
      desc: '第二段动作',
      hand: 'B',
      dur_s: 1,
      std_time: 1,
      rating: 1,
      allowance: 0.15,
      va_class: 'VA',
      outlier_flag: 0,
    },
  ];
  const segments = [
    {
      segment_id: 'segment-left',
      tenant_id: 'tenant-1',
      task_id: task.task_id,
      station_id: links[0].station_id,
      bol_version: 2,
      segment_no: 1,
      segment_name: '第一段',
      segment_kind: 'per_piece',
      include_in_ct: 1,
    },
    {
      segment_id: 'segment-right',
      tenant_id: 'tenant-1',
      task_id: task.task_id,
      station_id: links[0].station_id,
      bol_version: 2,
      segment_no: 2,
      segment_name: '第二段',
      segment_kind: 'per_piece',
      include_in_ct: 1,
    },
  ];
  const repositories = {
    TaskStation: { find: async () => links },
    Station: { find: async () => [{
      station_id: links[0].station_id,
      station_code: 'S01',
      name: '测试工位',
    }] },
    Element: { find: async () => elements },
    CycleObservation: { find: async () => cycles },
    DecompositionSegment: { find: async () => segments },
    AiSuggestionBatch: { find: async () => [] },
    AiSuggestion: { find: async () => [] },
    AiWasteBatch: { find: async () => [] },
    AiWasteIssue: { find: async () => [] },
    Line: { findOne: async () => ({ name: '测试产线', product_project: '' }) },
  };
  const ds = {
    getRepository: (entity) => {
      const repository = repositories[entity.name];
      assert.ok(repository, `unexpected repository ${entity.name}`);
      return repository;
    },
    query: async () => [],
  };
  const tasks = { assertTaskReadable: async () => task };
  const rules = { getActive: () => ({ json: { groups: [] } }) };
  const user = { tenantId: 'tenant-1', username: 'tester', displayName: '测试员' };
  return { ds, tasks, rules, user, task };
}

async function main() {
  const { ds, tasks, rules, user, task } = exportFixture();

  const va = await new VaAnalysisExportService(ds, tasks, rules)
    .export(task.task_id, 'station-segment-export', user);
  assert.equal(va.actionCount, 2);
  const vaWorkbook = new ExcelJS.Workbook();
  await vaWorkbook.xlsx.load(va.buffer);
  const vaSheet = vaWorkbook.getWorksheet('VA Template');
  assert.equal(vaSheet.getCell('D6').value, '第一段动作');
  assert.equal(vaSheet.getCell('D7').value, '第二段动作');

  const lca = await new LcaAnalysisExportService(ds, tasks, rules)
    .export(task.task_id, 'station-segment-export', user);
  assert.equal(lca.actionCount, 2);
  const lcaWorkbook = new ExcelJS.Workbook();
  await lcaWorkbook.xlsx.load(lca.buffer);
  const lcaSheet = lcaWorkbook.getWorksheet('S01 测试工位');
  assert.equal(lcaSheet.getCell('B9').value, '第一段动作');
  assert.equal(lcaSheet.getCell('B10').value, '第二段动作');

  const bol = await new BolCurrentExportService(ds, tasks, rules)
    .export(task.task_id, 'station-segment-export', user);
  assert.equal(bol.actionCount, 2);
  const bolWorkbook = new ExcelJS.Workbook();
  await bolWorkbook.xlsx.load(bol.buffer);
  const bolSheet = bolWorkbook.getWorksheet('Assembly WCT');
  assert.equal(bolSheet.getCell('D8').value, '第一段动作');
  assert.equal(bolSheet.getCell('D10').value, '第二段动作');

  console.log('Multi-segment VA/LCA/BOL export ordering: PASS');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
