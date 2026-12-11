const assert = require('node:assert/strict');
const path = require('node:path');
const ExcelJS = require('exceljs');

const { buildLcaWorkbook } = require(path.resolve(
  __dirname, '..', 'dist', 'src', 'modules', 'batch-export', 'lca-template-workbook.js'));
const { LcaAnalysisExportService } = require(path.resolve(
  __dirname, '..', 'dist', 'src', 'modules', 'batch-export', 'lca-analysis-export.service.js'));
const { collectAdoptedMeasures, ecrsaLetter } = require(path.resolve(
  __dirname, '..', 'dist', 'src', 'modules', 'batch-export', 'adopted-measures.js'));

const templatePath = path.resolve(__dirname, '..', '..', '..', 'standard_format', '动作分析表(LCA).xlsx');

function action(index, overrides = {}) {
  return {
    seq: index + 1,
    desc: `动作 ${index + 1}`,
    durS: 1,
    timeBucket: 'manual',
    hand: 'L',
    type: '装配',
    measures: [],
    ecrs: '',
    eliminated: false,
    afterDurS: 1,
    ...overrides,
  };
}

async function builderContract() {
  const model = {
    stations: [
      {
        sheetName: 'S01 测试工位',
        stationCode: 'S01',
        stationName: '测试工位',
        program: 'P-TEST',
        lineName: '测试产线',
        preparedBy: '测试员',
        exportedAt: new Date('2026-12-06T00:00:00Z'),
        actions: [
          action(0, {
            desc: '拿取 1pc前横梁 于 料箱（大臂）', durS: 2.5, type: '拿取', hand: 'L',
            measures: ['合并取料与放置动作'], ecrs: 'C', afterDurS: 1.5,
          }),
          action(1, {
            desc: '转身 180度（带料转身）', durS: 1.4, timeBucket: 'manual', type: '转身', hand: 'R',
            measures: ['调整布局，减少转身幅度'], ecrs: 'S', afterDurS: 0.7,
          }),
          action(2, {
            desc: '走动 3步（带料走动）', durS: 2, timeBucket: 'walk', type: '走动', hand: 'R',
            afterDurS: 2,
          }),
          action(3, {
            desc: '点检 前横梁排水口 共2处位置', durS: 3, type: '点检', hand: 'L',
            measures: ['导入简易自动化，代替手动点检'], ecrs: 'A', afterDurS: 0,
          }),
          action(4, {
            desc: '放置 打点笔 至 放置区', durS: 1, type: '放置', hand: 'L',
            measures: ['导入简易自动化，取消放置'], ecrs: 'E', eliminated: true, afterDurS: 0,
          }),
          action(5, {
            desc: '机器自动 点检 前横梁', durS: 3.5, timeBucket: 'machine', type: '机器自动', hand: 'B',
            afterDurS: 3.5,
          }),
        ],
        notes: [{ measures: '未匹配动作的改善', ecrs: 'R' }],
      },
      {
        sheetName: 'S02 空工位',
        stationCode: 'S02',
        stationName: '空工位',
        program: 'P-TEST',
        lineName: '测试产线',
        preparedBy: '测试员',
        exportedAt: new Date('2026-12-06T00:00:00Z'),
        actions: [],
        notes: [],
      },
    ],
  };
  const buffer = await buildLcaWorkbook(templatePath, model);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), ['S01 测试工位', 'S02 空工位']);
  assert.equal(workbook.worksheets.length, 2, 'one worksheet per selected station, no template sample sheets');

  const sheet = workbook.getWorksheet('S01 测试工位');
  const sourceWorkbook = new ExcelJS.Workbook();
  await sourceWorkbook.xlsx.readFile(templatePath);
  const sourceImageRange = sourceWorkbook.getWorksheet('动作分析表').getImages()[0].range;
  const exportedImageRange = sheet.getImages()[0].range;
  for (const anchor of ['tl', 'br']) {
    for (const coordinate of ['row', 'col']) {
      assert.ok(
        Math.abs(exportedImageRange[anchor][coordinate] - sourceImageRange[anchor][coordinate]) < 0.001,
        `logo ${anchor}.${coordinate} stays at the template position`,
      );
    }
  }

  assert.equal(sheet.getCell('E2').value, '01');
  assert.equal(sheet.getCell('N2').value, 'P-TEST');
  assert.equal(sheet.getCell('O2').value, '测试产线');
  assert.equal(sheet.getCell('P2').value, 'S01');
  assert.equal(sheet.getCell('Q2').value, '测试员');
  assert.ok(sheet.getCell('R2').value instanceof Date);

  assert.equal(sheet.getCell('A9').value, 1);
  assert.equal(sheet.getCell('B9').value, '拿取 1pc前横梁 于 料箱（大臂）');
  assert.equal(sheet.getCell('E9').value, '大臂');
  assert.equal(sheet.getCell('F9').value, 2.5);
  assert.equal(sheet.getCell('H9').value, 'C');
  assert.equal(sheet.getCell('I9').value, '合并取料与放置动作');
  assert.equal(sheet.getCell('M9').value, '拿取 1pc前横梁 于 料箱（大臂）');
  assert.equal(sheet.getCell('P9').value, '大臂');
  assert.equal(sheet.getCell('Q9').value, 1.5, 'after time deducts the allocated saving');

  assert.equal(sheet.getCell('A13').value, 5);
  assert.equal(sheet.getCell('H13').value, 'E');
  assert.equal(sheet.getCell('M13').value, null, 'E measures leave the after side blank');
  assert.equal(sheet.getCell('P13').value, null);
  assert.equal(sheet.getCell('Q13').value, null);

  assert.equal(sheet.getCell('G14').value, 3.5, 'machine time stays in the machine column');
  assert.equal(sheet.getCell('F14').value, null);
  assert.equal(sheet.getCell('R14').value, 3.5);
  assert.equal(sheet.getCell('Q14').value, null);

  assert.equal(sheet.getCell('B15').value, '已采纳措施（未匹配动作）');
  assert.equal(sheet.getCell('H15').value, 'R');
  assert.equal(sheet.getCell('I15').value, '未匹配动作的改善');
  assert.equal(sheet.getCell('M15').value, null);

  assert.equal(sheet.getCell('N4').value, 6, 'before action count');
  assert.equal(sheet.getCell('O4').value, 1, 'before walk count');
  assert.equal(sheet.getCell('P4').value, 1, 'before turn count');
  assert.equal(sheet.getCell('Q4').value, 0, 'before bend count');
  assert.equal(sheet.getCell('R4').value, 2, 'hand changes from L/R transitions');
  assert.equal(sheet.getCell('N5').value, 5, 'after action count excludes eliminated actions');
  assert.equal(sheet.getCell('O5').value, 1);
  assert.equal(sheet.getCell('P5').value, 1);
  assert.equal(sheet.getCell('R5').value, 2);
  assert.equal(sheet.getCell('N6').value.result, -1);

  assert.equal(sheet.getCell('C4').value.result, 9.9);
  assert.equal(sheet.getCell('D4').value.result, 3.5);
  assert.equal(sheet.getCell('E4').value.result, 13.4);
  assert.equal(sheet.getCell('C5').value.result, 4.2);
  assert.equal(sheet.getCell('D5').value.result, 3.5);
  assert.equal(sheet.getCell('E5').value.result, 7.7);
  assert.equal(sheet.getCell('E6').value.result, -5.7);

  assert.equal(sheet.getImages().length, 1, 'template logo is preserved on each station sheet');
  assert.equal(sheet.getCell('B9').isMerged, true);
  assert.equal(sheet.getCell('I9').isMerged, true);
  assert.equal(sheet.getCell('M9').isMerged, true);
  assert.equal(sheet.getCell('L9').border.right.style, 'thin');
  assert.equal(sheet.getCell('M9').border.left.style, 'thin');
  assert.equal(sheet.getCell('B15').isMerged, true, 'note row keeps the template merged layout');

  const empty = workbook.getWorksheet('S02 空工位');
  assert.equal(empty.getCell('N4').value, 0);
  assert.equal(empty.getCell('C4').value.result, '0');
}

async function longStationContract() {
  const actions = Array.from({ length: 60 }, (_, index) => action(index, {
    desc: `长表动作 ${index + 1}`,
    durS: 1,
    afterDurS: 1,
  }));
  const buffer = await buildLcaWorkbook(templatePath, {
    stations: [{
      sheetName: 'S-LONG',
      stationCode: 'S-LONG',
      stationName: '长表工位',
      program: 'P-LONG',
      lineName: '测试产线',
      preparedBy: '测试员',
      exportedAt: new Date('2026-12-06T00:00:00Z'),
      actions,
      notes: [],
    }],
  });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const sheet = workbook.getWorksheet('S-LONG');
  assert.equal(sheet.getCell('A68').value, 60, 'rows beyond the template sample range are populated');
  assert.equal(sheet.getCell('B68').value, '长表动作 60');
  assert.equal(sheet.getCell('B68').isMerged, true, 'extended rows keep merged description cells');
  assert.equal(sheet.getCell('M68').isMerged, true);
  assert.equal(sheet.getCell('L68').border.right.style, 'thin');
  assert.equal(sheet.getCell('M68').border.left.style, 'thin');
  assert.ok(sheet.getRow(68).height >= 15.75);
}

async function adoptedMeasureStationScopeContract() {
  const batch = {
    batch_id: 'batch-1', task_id: 'task-1', tenant_id: 'tenant-1',
    station_id: 'station-1', version: 1, element_source: 'manual',
  };
  const repositories = {
    AiSuggestionBatch: { find: async () => [batch] },
    AiSuggestion: { find: async () => [{
      batch_id: batch.batch_id, station_id: 'station-1', version: 1,
      status: '已采纳', measure: '跨工位引用不可挂接', element_ids: 'foreign-element',
    }] },
    AiWasteBatch: { find: async () => [] },
    AiWasteIssue: { find: async () => [] },
  };
  const ds = {
    getRepository: (entity) => {
      const repository = repositories[entity.name];
      assert.ok(repository, `unexpected repository ${entity.name}`);
      return repository;
    },
  };
  const result = await collectAdoptedMeasures(
    ds,
    'task-1',
    'tenant-1',
    [
      { station_id: 'station-1', station_code_snapshot: 'S01' },
      { station_id: 'station-2', station_code_snapshot: 'S02' },
    ],
    new Map([['station-1', 1], ['station-2', 1]]),
    new Map([['foreign-element', { stationId: 'station-2', seq: 1 }]]),
    new Map(),
  );
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0].stationId, 'station-1');
  assert.deepEqual(result.records[0].actions, [], 'an adopted measure must not attach to another station action');
}

async function serviceContract() {
  assert.equal(ecrsaLetter('S', '自动化'), 'A');
  assert.equal(ecrsaLetter('E', '取消'), 'E');
  assert.equal(ecrsaLetter('C', '合并'), 'C');
  assert.equal(ecrsaLetter('简化', null), 'S');

  const task = {
    task_id: 'task-1', task_no: 'TASK-1', name: '动作分析表任务', status: 'active',
    line_id: 'line-1', project_no_snapshot: 'P-TEST',
  };
  const links = [
    { tenant_id: 'tenant-1', task_id: 'task-1', station_id: 'station-1', station_code_snapshot: 'S01',
      station_name_snapshot: '测试工位', bol_version: 2, seq_no: 1, membership_status: 'active' },
    { tenant_id: 'tenant-1', task_id: 'task-1', station_id: 'station-2', station_code_snapshot: 'S02',
      station_name_snapshot: '未选工位', bol_version: 1, seq_no: 2, membership_status: 'active' },
  ];
  const linkedSuggestionBatch = {
    batch_id: 'suggestion-batch-1', task_id: 'task-1', tenant_id: 'tenant-1',
    station_id: 'station-1', version: 2, element_source: 'manual', status: 'done',
  };
  const unlinkedSuggestionBatch = {
    batch_id: 'suggestion-batch-unlinked', task_id: null, tenant_id: 'tenant-1',
    station_id: 'station-1', version: 2, element_source: 'manual', status: 'done',
  };
  const linkedWasteBatch = {
    batch_id: 'waste-batch-1', task_id: 'task-1', tenant_id: 'tenant-1',
    station_id: 'station-1', version: 2, element_source: 'manual', status: 'done',
  };
  let wasteBatchCalls = 0;
  let wasteIssueCalls = 0;
  const repositories = {
    TaskStation: { find: async () => links },
    CycleObservation: { find: async () => [] },
    DecompositionSegment: { find: async () => [] },
    Station: { find: async () => [
      { station_id: 'station-1', station_code: 'S01', name: '测试工位' },
    ] },
    Element: { find: async () => [
      { element_id: 'element-1', station_id: 'station-1', task_id: 'task-1', source: 'manual',
        bol_version: 2, seq: 1, type: '拿取', desc: '拿取 1pc前横梁 于 料箱（大臂）', dur_s: 2.5,
        va_class: 'VA', hand: 'L' },
      { element_id: 'element-2', station_id: 'station-1', task_id: 'task-1', source: 'manual',
        bol_version: 2, seq: 2, type: '转身', desc: '转身 180度（带料转身）', dur_s: 1.4,
        va_class: 'NVA', hand: 'R' },
      { element_id: 'element-3', station_id: 'station-1', task_id: 'task-1', source: 'manual',
        bol_version: 2, seq: 3, type: '走动', desc: '走动 3步（带料走动）', dur_s: 2,
        va_class: 'NVA', hand: 'R' },
      { element_id: 'element-4', station_id: 'station-1', task_id: 'task-1', source: 'manual',
        bol_version: 2, seq: 4, type: '点检', desc: '点检 前横梁排水口 共2处位置', dur_s: 3,
        va_class: 'RNVA', hand: 'L' },
      { element_id: 'element-5', station_id: 'station-1', task_id: 'task-1', source: 'manual',
        bol_version: 2, seq: 5, type: '放置', desc: '放置 打点笔 至 放置区', dur_s: 1,
        va_class: 'RNVA', hand: 'L' },
      { element_id: 'element-6', station_id: 'station-1', task_id: 'task-1', source: 'manual',
        bol_version: 2, seq: 6, type: '机器自动', desc: '机器自动 点检 前横梁', dur_s: 3.5,
        va_class: 'NVA', hand: 'B' },
      { element_id: 'element-ai', station_id: 'station-1', task_id: 'task-1', source: 'ai_assisted',
        bol_version: 2, seq: 7, type: '机器自动', desc: 'AI动作', dur_s: 1, va_class: 'NVA', hand: 'B' },
      { element_id: 'element-old', station_id: 'station-1', task_id: 'task-1', source: 'manual',
        bol_version: 1, seq: 8, type: '装配', desc: '旧版本动作', dur_s: 1, va_class: 'NVA', hand: 'L' },
    ] },
    AiSuggestionBatch: { find: async () => [linkedSuggestionBatch, unlinkedSuggestionBatch] },
    AiSuggestion: { find: async () => [
      { suggestion_id: 'suggestion-c', batch_id: linkedSuggestionBatch.batch_id, station_id: 'station-1',
        version: 2, element_ids: 'element-1', status: '已采纳', measure: '合并取料与放置动作',
        method: 'C', action_class: '合并', est_save_s: 1, created_at: new Date('2026-12-06T00:00:00Z') },
      { suggestion_id: 'suggestion-a', batch_id: linkedSuggestionBatch.batch_id, station_id: 'station-1',
        version: 2, element_ids: 'element-4,missing-element', status: '已采纳',
        measure: '导入简易自动化，代替手动点检', method: 'S', action_class: '自动化', est_save_s: 3,
        created_at: new Date('2026-12-06T00:00:01Z') },
      { suggestion_id: 'suggestion-e', batch_id: linkedSuggestionBatch.batch_id, station_id: 'station-1',
        version: 2, element_ids: 'element-5', status: '已采纳', measure: '导入简易自动化，取消放置',
        method: 'E', action_class: '取消', est_save_s: 1, created_at: new Date('2026-12-06T00:00:02Z') },
      { suggestion_id: 'suggestion-note', batch_id: linkedSuggestionBatch.batch_id, station_id: 'station-1',
        version: 2, element_ids: 'missing-element', status: '已采纳', measure: '未匹配动作的改善',
        method: 'R', action_class: '重排', est_save_s: 0.5, created_at: new Date('2026-12-06T00:00:03Z') },
      { suggestion_id: 'suggestion-pending', batch_id: linkedSuggestionBatch.batch_id, station_id: 'station-1',
        version: 2, element_ids: 'element-1', status: '待审', measure: '待审措施不应导出',
        method: 'S', action_class: '简化', est_save_s: 2, created_at: new Date('2026-12-06T00:00:04Z') },
      { suggestion_id: 'suggestion-unlinked', batch_id: unlinkedSuggestionBatch.batch_id,
        station_id: 'station-1', version: 2, element_ids: 'element-1', status: '已采纳',
        measure: '未绑定任务措施', method: 'S', action_class: '简化', est_save_s: 1,
        created_at: new Date('2026-12-06T00:00:05Z') },
    ] },
    AiWasteBatch: { find: async () => {
      wasteBatchCalls += 1;
      return wasteBatchCalls === 1 ? [linkedWasteBatch] : [];
    } },
    AiWasteIssue: { find: async () => {
      wasteIssueCalls += 1;
      return wasteIssueCalls === 1
        ? [
          { issue_id: 'issue-s', batch_id: linkedWasteBatch.batch_id, station_id: 'station-1',
            version: 2, element_refs: '2', waste_type: '动作浪费', problem: '转身幅度过大',
            ecrs: 'S', suggestion: '调整布局，减少转身幅度', est_save_s: 0.7, status: '已确认',
            created_at: new Date('2026-12-06T00:01:00Z') },
          { issue_id: 'issue-pending', batch_id: linkedWasteBatch.batch_id, station_id: 'station-1',
            version: 2, element_refs: '3', waste_type: '动作浪费', problem: '走動浪費',
            ecrs: 'E', suggestion: '待处理措施不应导出', est_save_s: 1, status: '待处理',
            created_at: new Date('2026-12-06T00:01:01Z') },
        ]
        : [];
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
  const service = new LcaAnalysisExportService(
    ds,
    { assertTaskReadable: async () => task },
    { getActive: () => ({ json: { groups: [] } }) },
  );
  const result = await service.export('task-1', 'station-1', {
    tenantId: 'tenant-1', username: 'tester', displayName: '测试员',
  });
  assert.equal(result.stationCount, 1);
  assert.equal(result.sheetCount, 1);
  assert.equal(result.actionCount, 6, 'only manual elements from the task-locked version are exported');
  assert.equal(result.measureCount, 5, 'adopted suggestions, confirmed issues, and unmatched measures are counted');
  assert.equal(result.unlinkedMeasureCount, 1, 'only adopted measures without task linkage are counted');

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(result.buffer);
  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), ['S01 测试工位']);
  const sheet = workbook.getWorksheet('S01 测试工位');
  assert.equal(sheet.getCell('H9').value, 'C');
  assert.equal(sheet.getCell('Q9').value, 1.5);
  assert.equal(sheet.getCell('H10').value, 'S');
  assert.equal(sheet.getCell('Q10').value, 0.7);
  assert.equal(sheet.getCell('H12').value, 'A', 'action_class=自动化 maps to A even when method is S');
  assert.equal(sheet.getCell('Q12').value, 0);
  assert.equal(sheet.getCell('H13').value, 'E');
  assert.equal(sheet.getCell('M13').value, null);
  assert.match(String(sheet.getCell('I15').value), /未匹配动作的改善/);
  assert.doesNotMatch(
    [sheet.getCell('I9').value, sheet.getCell('I10').value, sheet.getCell('I12').value, sheet.getCell('I13').value]
      .map(String).join('|'),
    /待审措施|待处理措施|未绑定任务措施/,
  );
  assert.equal(sheet.getCell('N4').value, 6);
  assert.equal(sheet.getCell('N5').value, 5);
  assert.equal(sheet.getCell('C4').value.result, 9.9);
  assert.equal(sheet.getCell('C5').value.result, 4.2);
  assert.equal(sheet.getCell('D4').value.result, 3.5);
  assert.equal(sheet.getCell('D5').value.result, 3.5);
}

async function main() {
  await builderContract();
  await longStationContract();
  await adoptedMeasureStationScopeContract();
  await serviceContract();
  console.log('LCA analysis export workbook contract: PASS');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
