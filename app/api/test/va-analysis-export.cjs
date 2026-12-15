const assert = require('node:assert/strict');
const path = require('node:path');
const ExcelJS = require('exceljs');

const { buildVaTemplateWorkbook, routeFromDescription } =
  require(path.resolve(__dirname, '..', 'dist', 'src', 'modules', 'batch-export', 'va-template-workbook.js'));
const { VaAnalysisExportService } =
  require(path.resolve(__dirname, '..', 'dist', 'src', 'modules', 'batch-export', 'va-analysis-export.service.js'));
const templatePath = path.resolve(__dirname, '..', '..', '..', 'standard_format', '增值非增值分析表.xlsx');

async function main() {
  assert.equal(routeFromDescription('抬起零件（前臂）'), '小臂');
  assert.equal(routeFromDescription('检查卡扣'), '');

  const actions = Array.from({ length: 333 }, (_, index) => ({
    stationCode: 'S01',
    stationName: '测试工位',
    seq: index + 1,
    desc: index === 0 ? '拿取零件（前臂）' : `手工作业 ${index + 1}`,
    durS: [2.5, 1.25, 0.75, 3.5, 1.5, 2][index] ?? 0.1,
    timeBucket: ['manual', 'manual', 'manual', 'machine', 'walk', 'wait'][index] ?? 'manual',
    vaClass: ['VA', 'RNVA', 'NVA', 'NVA', 'NVA', 'RNVA'][index] ?? '',
    measures: index === 0 ? ['已采纳措施：改善工作台取料动作'] : [],
  }));
  const notes = [{
    stationCode: 'S01',
    stationName: '测试工位',
    desc: '已采纳措施（未匹配动作）',
    text: '已采纳措施：调整未关联动作的作业方法',
  }];

  const sourceWorkbook = new ExcelJS.Workbook();
  await sourceWorkbook.xlsx.readFile(templatePath);
  const sourceSheets = sourceWorkbook.worksheets.map((sheet) => sheet.name);
  const sourceValidation = sourceWorkbook.getWorksheet('VA Template').getCell('K6').dataValidation;
  const buffer = await buildVaTemplateWorkbook(templatePath, {
    program: 'P-TEST',
    lineName: '测试产线',
    preparedBy: 'tester',
    exportedAt: new Date('2026-01-01T00:00:00Z'),
    actions,
    notes,
  });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const sheet = workbook.getWorksheet('VA Template');
  assert.ok(sheet);
  assert.deepEqual(workbook.worksheets.map((item) => item.name), sourceSheets);
  assert.equal(workbook.worksheets.length, 2, 'company workbook must retain exactly two template worksheets');
  assert.equal(sheet.getColumn(13).width, 50, 'Action column must be wider than the source template');
  assert.equal(sheet.getCell('A6').value, 'S01');
  assert.equal(sheet.getCell('D6').value, '拿取零件（前臂）');
  assert.equal(sheet.getCell('F6').value, '小臂');
  assert.equal(sheet.getCell('G6').value, 2.5);
  assert.equal(sheet.getCell('K6').value, 'VA');
  assert.equal(sheet.getCell('L6').value, 'Y', 'IF Improved marks actions with adopted measures');
  assert.equal(sheet.getCell('M6').value, '已采纳措施：改善工作台取料动作');
  assert.equal(sheet.getCell('L7').value, null, 'actions without adopted measures must leave IF Improved blank');
  assert.equal(sheet.getCell('G7').value, 1.25);
  assert.equal(sheet.getCell('H7').value, null);
  assert.equal(sheet.getCell('H9').value, 3.5);
  assert.equal(sheet.getCell('G9').value, null);
  assert.equal(sheet.getCell('K9').value, 'Machine');
  assert.equal(sheet.getCell('I10').value, 1.5);
  assert.equal(sheet.getCell('J11').value, 2);
  for (let row = 6; row <= 11; row += 1) {
    const operatorTimes = [7, 9, 10].filter((column) => {
      const value = sheet.getCell(row, column).value;
      return value !== null && value !== undefined && value !== '';
    });
    assert.ok(operatorTimes.length <= 1, `row ${row} has multiple operator-time categories`);
  }
  assert.equal(sheet.getCell('A338').value, 'S01', 'rows beyond the template sample range must be populated');
  assert.equal(sheet.getCell('D339').value, '已采纳措施（未匹配动作）');
  assert.match(String(sheet.getCell('M339').value), /调整未关联动作的作业方法/);
  assert.equal(sheet.getCell('G339').value, null, 'unmatched notes must not add operator time');
  if (sourceValidation) {
    assert.deepEqual(sheet.getCell('K338').dataValidation, sourceValidation);
  }
  assert.equal(sheet.getCell('G4').value.result, 2.5);
  assert.equal(sheet.getCell('H4').value.result, 3.25);
  assert.equal(sheet.getCell('I4').value.result, 2.25);
  assert.equal(sheet.getCell('J4').value.result, 3.5);

  assert.equal(workbook.getWorksheet('浪费识别与建议明细'), undefined);

  const task = {
    task_id: 'task-1', task_no: 'TASK-1', name: '任务范围测试', status: 'active',
    line_id: 'line-1', project_no_snapshot: 'P-TEST',
  };
  const links = [
    { tenant_id: 'tenant-1', task_id: 'task-1', station_id: 'station-1', station_code_snapshot: 'S01',
      station_name_snapshot: '测试工位', bol_version: 2, seq_no: 1, membership_status: 'active',
      operation_mode: 'human_machine' },
    { tenant_id: 'tenant-1', task_id: 'task-1', station_id: 'station-2', station_code_snapshot: 'S02',
      station_name_snapshot: '未选工位', bol_version: 1, seq_no: 2, membership_status: 'active' },
  ];
  const linkedSuggestionBatch = {
    batch_id: 'suggestion-batch-1', task_id: 'task-1', tenant_id: 'tenant-1',
    station_id: 'station-1', version: 2, element_source: 'manual', status: 'completed',
  };
  const unlinkedSuggestionBatch = {
    batch_id: 'suggestion-batch-unlinked', task_id: null, tenant_id: 'tenant-1',
    station_id: 'station-1', version: 2, element_source: 'manual', status: 'completed',
  };
  const unlinkedEmptySuggestionBatch = {
    batch_id: 'suggestion-batch-empty', task_id: null, tenant_id: 'tenant-1',
    station_id: 'station-1', version: 2, element_source: 'manual', status: 'failed',
  };
  const linkedWasteBatch = {
    batch_id: 'waste-batch-1', task_id: 'task-1', tenant_id: 'tenant-1',
    station_id: 'station-1', version: 2, element_source: 'manual', status: 'completed',
  };
  const unlinkedWasteBatch = {
    batch_id: 'waste-batch-unlinked', task_id: null, tenant_id: 'tenant-1',
    station_id: 'station-1', version: 2, element_source: 'manual', status: 'completed',
  };
  let wasteBatchCalls = 0;
  let issueCalls = 0;
  const repositories = {
    TaskStation: { find: async () => links },
    CycleObservation: { find: async () => [] },
    DecompositionSegment: { find: async () => [] },
    Station: { find: async () => [{
      station_id: 'station-1', station_code: 'S01', name: '测试工位',
    }] },
    Element: { find: async () => [
      { element_id: 'element-1', station_id: 'station-1', task_id: 'task-1', source: 'manual',
        bol_version: 2, seq: 1, type: '装配', desc: '手工作业（手腕）', dur_s: 2.5, va_class: 'VA',
        machine_desc: '设备压合', machine_start_ms: 1000, machine_end_ms: 2000 },
      { element_id: 'element-machine', station_id: 'station-1', task_id: 'task-1', source: 'manual',
        bol_version: 2, seq: 2, type: '机器自动', desc: '设备自动运行', dur_s: 3.5, va_class: 'NVA' },
      { element_id: 'element-walk', station_id: 'station-1', task_id: 'task-1', source: 'manual',
        bol_version: 2, seq: 3, type: '走动', desc: '走动取料', dur_s: 1.5, va_class: 'NVA' },
      { element_id: 'element-wait', station_id: 'station-1', task_id: 'task-1', source: 'manual',
        bol_version: 2, seq: 4, type: '等待', desc: '等待设备', dur_s: 2, va_class: 'RNVA' },
      { element_id: 'element-ai', station_id: 'station-1', task_id: 'task-1', source: 'ai_assisted',
        bol_version: 2, seq: 5, type: '机器自动', desc: 'AI动作', dur_s: 1, va_class: 'NVA' },
      { element_id: 'element-old', station_id: 'station-1', task_id: 'task-1', source: 'manual',
        bol_version: 1, seq: 6, type: '装配', desc: '旧版本动作', dur_s: 1, va_class: 'NVA' },
    ] },
    AiSuggestionBatch: { find: async () => [
      linkedSuggestionBatch, unlinkedSuggestionBatch, unlinkedEmptySuggestionBatch,
    ] },
    AiSuggestion: { find: async () => [
      { suggestion_id: 'suggestion-linked', batch_id: linkedSuggestionBatch.batch_id,
        station_id: 'station-1', version: 2, element_ids: 'element-1,missing-element', status: '待复核',
        measure: '优化取料', eliminate_basis: '现有操作', method: '简化', reject_reason: null,
        created_at: new Date('2026-01-01T00:00:00Z'), reviewed_by: null },
      { suggestion_id: 'suggestion-adopted', batch_id: linkedSuggestionBatch.batch_id,
        station_id: 'station-1', version: 2, element_ids: 'element-1', status: '已采纳',
        measure: '合并取料与\n放置动作' },
      { suggestion_id: 'suggestion-unlinked', batch_id: unlinkedSuggestionBatch.batch_id,
        station_id: 'station-1', version: 2, element_ids: 'element-1', status: '已否决',
        measure: '不应导出', reject_reason: '来源未绑定任务' },
      { suggestion_id: 'suggestion-unlinked-adopted', batch_id: unlinkedSuggestionBatch.batch_id,
        station_id: 'station-1', version: 2, element_ids: 'element-1', status: '已采纳',
        measure: '未绑定措施不得写入当前任务' },
    ] },
    AiWasteBatch: { find: async () => {
      wasteBatchCalls += 1;
      return wasteBatchCalls === 1 ? [linkedWasteBatch] : [unlinkedWasteBatch];
    } },
    AiWasteIssue: { find: async () => {
      issueCalls += 1;
      return issueCalls === 1
        ? [
          { issue_id: 'issue-linked', batch_id: linkedWasteBatch.batch_id, station_id: 'station-1',
            version: 2, element_refs: '1', waste_type: '动作浪费', problem: '重复取放',
            ecrs: 'S', suggestion: '待处理措施不应导出', est_save_s: 1, priority: 2, tier: 'P2',
            status: '待处理', created_at: new Date('2026-01-01T00:00:00Z') },
          { issue_id: 'issue-adopted', batch_id: linkedWasteBatch.batch_id, station_id: 'station-1',
            version: 2, element_refs: '1', waste_type: '动作浪费', problem: '合并清洁与标签作业',
            ecrs: 'S', suggestion: '合并导轨清洁与标签工序', est_save_s: 1, priority: 2, tier: 'P2',
            status: '已确认', created_at: new Date('2026-01-01T00:00:00Z') },
          { issue_id: 'issue-reviewed', batch_id: linkedWasteBatch.batch_id, station_id: 'station-1',
            version: 2, element_refs: '1', waste_type: '动作浪费', problem: '尚未转入改善',
            ecrs: 'S', suggestion: '已复核措施不应导出', est_save_s: 1, priority: 2, tier: 'P2',
            status: '已复核', created_at: new Date('2026-01-01T00:00:00Z') },
        ]
        : [{ issue_id: 'issue-unlinked', batch_id: null, station_id: 'station-1',
          version: 2, element_refs: '1', waste_type: '动作浪费', problem: '未绑定',
          ecrs: 'S', suggestion: '不要导出', est_save_s: 1, priority: 2, tier: 'P2',
          status: '待处理' }];
    } },
    Line: { findOne: async () => ({ name: '测试产线', product_project: 'P-TEST' }) },
  };
  const ds = {
    getRepository: (entity) => {
      const repository = repositories[entity.name];
      assert.ok(repository, `unexpected repository ${entity.name}`);
      return repository;
    },
  };
  const service = new VaAnalysisExportService(
    ds,
    { assertTaskReadable: async () => task },
    { getActive: () => ({ json: { groups: [] } }) },
  );
  const result = await service.export('task-1', 'station-1', {
    tenantId: 'tenant-1', username: 'tester', displayName: '测试员',
  });
  assert.equal(result.stationCount, 1);
  assert.equal(result.actionCount, 4, 'only manual elements from the task-locked version are exported');
  assert.equal(result.measureCount, 2, 'only adopted suggestion and confirmed issue measures are exported');
  assert.equal(result.unlinkedMeasureCount, 1, 'only adopted measures without task linkage are counted');
  const scopedWorkbook = new ExcelJS.Workbook();
  await scopedWorkbook.xlsx.load(result.buffer);
  const scopedMain = scopedWorkbook.getWorksheet('VA Template');
  assert.equal(scopedWorkbook.worksheets.length, 3);
  assert.equal(scopedMain.getCell('A6').value, 'S01');
  assert.equal(scopedMain.getCell('F6').value, '手腕');
  assert.equal(scopedMain.getCell('G6').value, 2.5);
  assert.equal(scopedMain.getCell('H6').value, 1, 'human-machine interval is displayed beside Work');
  assert.equal(scopedMain.getCell('H7').value, 3.5);
  assert.equal(scopedMain.getCell('G7').value, null);
  assert.equal(scopedMain.getCell('I8').value, 1.5);
  assert.equal(scopedMain.getCell('J9').value, 2);
  assert.equal(scopedMain.getCell('J4').value.result, 4.5, 'Machine total includes attached equipment records');
  const machineDetails = scopedWorkbook.getWorksheet('设备并行明细');
  assert.equal(machineDetails.getCell('A6').value, 'S01');
  assert.equal(machineDetails.getCell('F6').value, '手工作业（手腕）');
  assert.equal(machineDetails.getCell('H6').value, '设备压合');
  assert.equal(machineDetails.getCell('K6').value, 1);
  assert.equal(machineDetails.getCell('E3').value, 1);
  assert.equal(scopedMain.getCell('L6').value, 'Y', 'adopted suggestions and confirmed improvement measures mark IF Improved');
  assert.equal(scopedMain.getCell('L7').value, null);
  assert.match(String(scopedMain.getCell('M6').value), /已采纳措施：合并取料与 放置动作/);
  assert.match(String(scopedMain.getCell('M6').value), /已采纳措施：合并导轨清洁与标签工序/);
  assert.doesNotMatch(String(scopedMain.getCell('M6').value), /待复核|待处理|已复核措施|优化取料|重复取放|观察记录/);
  assert.doesNotMatch(String(scopedMain.getCell('M6').value), /未绑定措施不得写入当前任务/);
  assert.equal(scopedMain.getCell('M10').value, null, 'non-adopted records must not create output rows');
  assert.equal(scopedWorkbook.getWorksheet('浪费识别与建议明细'), undefined);

  const machineTask = {
    task_id: 'machine-task', task_no: 'MACHINE-TASK', name: '纯设备导出测试',
    status: 'active', line_id: 'machine-line', project_no_snapshot: 'P-MACHINE',
  };
  const machineLink = {
    tenant_id: 'tenant-1', task_id: 'machine-task', station_id: 'machine-station',
    station_code_snapshot: 'M01', station_name_snapshot: '设备工位',
    bol_version: 1, seq_no: 1, membership_status: 'active', operation_mode: 'machine_only',
  };
  const machineCycles = [1, 2].map((cycleNo) => ({
    cycle_id: `machine-cycle-${cycleNo}`, station_id: 'machine-station', bol_version: 1,
    cycle_no: cycleNo, start_ms: (cycleNo - 1) * 10000, end_ms: cycleNo * 10000,
    good_qty: 1, status: 'normal', include_in_stats: 1,
  }));
  const machineElements = [
    { element_id: 'machine-action-1', station_id: 'machine-station', source: 'manual',
      bol_version: 1, seq: 1, cycle_id: 'machine-cycle-1', actor_kind: 'machine',
      type: '机器自动', desc: '设备自动压合', dur_s: 2, std_time: 0, outlier_flag: 0 },
    { element_id: 'machine-action-2', station_id: 'machine-station', source: 'manual',
      bol_version: 1, seq: 1, cycle_id: 'machine-cycle-2', actor_kind: 'machine',
      type: '机器自动', desc: '设备自动压合', dur_s: 4, std_time: 0, outlier_flag: 0 },
  ];
  const machineRepositories = {
    TaskStation: { find: async () => [machineLink] },
    CycleObservation: { find: async () => machineCycles },
    DecompositionSegment: { find: async () => [] },
    Station: { find: async () => [{
      station_id: 'machine-station', station_code: 'M01', name: '设备工位',
    }] },
    Element: { find: async () => machineElements },
    AiSuggestionBatch: { find: async () => [] },
    AiSuggestion: { find: async () => [] },
    AiWasteBatch: { find: async () => [] },
    AiWasteIssue: { find: async () => [] },
    Line: { findOne: async () => ({ name: '设备线', product_project: 'P-MACHINE' }) },
  };
  const machineService = new VaAnalysisExportService(
    {
      getRepository: (entity) => {
        const repository = machineRepositories[entity.name];
        assert.ok(repository, `unexpected machine export repository ${entity.name}`);
        return repository;
      },
    },
    { assertTaskReadable: async () => machineTask },
    { getActive: () => ({ json: { groups: [] } }) },
  );
  const machineResult = await machineService.export('machine-task', undefined, {
    tenantId: 'tenant-1', username: 'tester', displayName: '测试员',
  });
  const machineWorkbook = new ExcelJS.Workbook();
  await machineWorkbook.xlsx.load(machineResult.buffer);
  const machineMain = machineWorkbook.getWorksheet('VA Template');
  const machineActorDetails = machineWorkbook.getWorksheet('设备并行明细');
  assert.equal(machineResult.actionCount, 1, 'pure machine actors are visible as Machine rows');
  assert.ok(machineActorDetails, 'pure machine actors appear in the supplemental detail sheet');
  assert.equal(machineActorDetails.getCell('E6').value, '—');
  assert.equal(machineActorDetails.getCell('L6').value, '独立设备主体 · 样本归一');
  assert.equal(machineActorDetails.getCell('C6').value, '样本归一');
  assert.equal(machineActorDetails.getCell('H6').value, '设备自动压合');
  assert.equal(machineActorDetails.getCell('K6').value, 3, 'duration is normalized across good quantity');
  assert.equal(machineActorDetails.getCell('I6').value, '—', 'normalized duration has no misleading single-cycle timestamps');
  assert.equal(machineMain.getCell('H6').value, 3, 'pure machine time is displayed in the main Machine column');
  assert.equal(machineMain.getCell('K6').value, 'Machine');
  assert.equal(machineMain.getCell('J4').value.result, 3, 'pure machine time contributes to the Machine total');
  console.log('VA analysis export workbook contract: PASS');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
