const assert = require('node:assert/strict');
const path = require('node:path');
const ExcelJS = require('exceljs');
const JSZip = require('jszip');

const { buildBolWorkbook } = require(path.resolve(
  __dirname, '..', 'dist', 'src', 'modules', 'batch-export', 'bol-template-workbook.js'));
const { BolCurrentExportService } = require(path.resolve(
  __dirname, '..', 'dist', 'src', 'modules', 'batch-export', 'bol-current-export.service.js'));

const templatePath = path.resolve(
  __dirname, '..', '..', '..', 'standard_format', 'BOL Template v01 20201015.xlsx');

function formulaMap(workbook) {
  const formulas = {};
  for (const sheet of workbook.worksheets) {
    sheet.eachRow((row) => row.eachCell((cell) => {
      if (cell.value && typeof cell.value === 'object' && 'formula' in cell.value) {
        formulas[`${sheet.name}!${cell.address}`] = cell.value.formula;
      }
    }));
  }
  return formulas;
}

function action(overrides = {}) {
  return {
    description: '取出工件并装入工装',
    timeBucket: 'manual',
    standardTime: 3.45,
    ...overrides,
  };
}

function element(overrides = {}) {
  return {
    element_id: 'element-1',
    station_id: 'station-1',
    source: 'manual',
    bol_version: 2,
    seq: 1,
    cycle_id: null,
    type: '拿取',
    desc: '取出工件并装入工装',
    dur_s: 3,
    rating: 1.0,
    allowance: 0.15,
    std_time: 3.45,
    ...overrides,
  };
}

async function workbookContract() {
  const source = new ExcelJS.Workbook();
  await source.xlsx.readFile(templatePath);
  const originalFormulas = formulaMap(source);
  const model = {
    programName: 'NL-3B',
    programType: 'BLTS',
    customer: 'Geely',
    programId: 'P-2026-001',
    status: 'Gate B',
    customerLocation: '',
    stations: [
      { code: 'S01', name: '前横梁装配', actions: [action()] },
      { code: 'S02', name: '后横梁装配', actions: [action({
        description: '移送部件至下一工位',
        timeBucket: 'walk',
        standardTime: 1.72,
      })] },
    ],
  };

  const output = new ExcelJS.Workbook();
  const exportedBuffer = await buildBolWorkbook(templatePath, model);
  await output.xlsx.load(exportedBuffer);
  assert.deepEqual(output.worksheets.map((sheet) => sheet.name), source.worksheets.map((sheet) => sheet.name));
  assert.deepEqual(formulaMap(output), originalFormulas, 'all template formulas remain unchanged');

  const overview = output.getWorksheet('Overview BOL');
  assert.equal(overview.getCell('J4').value, 'NL-3B');
  assert.equal(overview.getCell('J5').value, 'BLTS');
  assert.equal(overview.getCell('J6').value, 'Geely');
  assert.equal(overview.getCell('AF4').value, 'P-2026-001');
  assert.equal(overview.getCell('AF5').value, 'Gate B');
  assert.equal(overview.getCell('AF6').value, null);

  const wct = output.getWorksheet('Assembly WCT');
  assert.equal(wct.getCell('A8').value, 1);
  assert.equal(wct.getCell('B8').value, 'S01');
  assert.equal(wct.getCell('C8').value, '前横梁装配');
  assert.equal(wct.getCell('D8').value, '取出工件并装入工装');
  assert.equal(wct.getCell('E8').value, 3.45);
  assert.equal(wct.getCell('A8').isMerged, true, 'the original two-row action layout is preserved');
  assert.equal(wct.getCell('A9').value, 1, 'merged pair cells retain the same OP value');
  assert.equal(wct.getCell('A10').value, null, 'a blank pair separates stations');
  assert.equal(wct.getCell('A12').value, 2);
  assert.equal(wct.getCell('B12').value, 'S02');
  assert.equal(wct.getCell('G12').value, 1.72);
  assert.equal(wct.getCell('B14').value, null, 'template sample actions are cleared');
  assert.deepEqual(wct.getCell('A8').style, source.getWorksheet('Assembly WCT').getCell('A8').style);

  const sos = output.getWorksheet('Assembly SOS');
  assert.equal(sos.getCell('B5').value, 'S01');
  assert.equal(sos.getCell('B6').value, 'S02');
  assert.equal(sos.getCell('B7').value, null, 'unused template station codes are removed');
  assert.equal(sos.getCell('F5').value, 'O');
  assert.equal(sos.getCell('G6').value, 'O');
  assert.equal(sos.getCell('H7').value, null, 'template sample operator marks are removed');
  const blueMarkRule = sos.model.conditionalFormattings
    .flatMap((formatting) => formatting.rules)
    .find((rule) => rule.style?.fill?.bgColor?.argb === 'FFBDD7EE');
  assert.ok(blueMarkRule, 'operator O cells use the template light-blue conditional format');
  assert.deepEqual(sos.getCell('B5').style, source.getWorksheet('Assembly SOS').getCell('B5').style);

  const archive = await JSZip.loadAsync(exportedBuffer);
  const chartParts = Object.keys(archive.files)
    .filter((name) => /^xl\/charts\/chart\d+\.xml$/.test(name))
    .sort();
  const workbookXml = await archive.file('xl/workbook.xml').async('string');
  assert.match(workbookXml, /<calcPr[^>]*fullCalcOnLoad="1"/, 'Excel recalculates template formulas on open');
  assert.deepEqual(chartParts, [
    'xl/charts/chart1.xml',
    'xl/charts/chart2.xml',
    'xl/charts/chart3.xml',
    'xl/charts/chart4.xml',
  ], 'template charts are retained after workbook export');
  const assemblyDrawing = await archive.file('xl/drawings/drawing4.xml').async('string');
  const assemblyDrawingRelationships = await archive.file('xl/drawings/_rels/drawing4.xml.rels').async('string');
  assert.match(assemblyDrawing, /<xdr:row>3<\/xdr:row>/, 'operator balance chart remains anchored at B4');
  assert.match(assemblyDrawing, /<xdr:row>33<\/xdr:row>/, 'station balance chart remains anchored at B34');
  assert.match(assemblyDrawingRelationships, /Target="\.\.\/charts\/chart1\.xml"/);
  assert.match(assemblyDrawingRelationships, /Target="\.\.\/charts\/chart2\.xml"/);
}

async function serviceContract() {
  const task = {
    task_id: 'task-1',
    task_no: 'TASK-1',
    name: 'NL-3B 改善现状',
    status: 'active',
    line_id: 'line-1',
    project_id: 'project-1',
    project_no_snapshot: 'P-2026-001',
  };
  const links = [
    { tenant_id: 'tenant-1', task_id: 'task-1', station_id: 'station-1', station_code_snapshot: 'S01',
      station_name_snapshot: '前横梁装配', bol_version: 2, seq_no: 1, membership_status: 'active',
      operation_mode: 'human_machine' },
    { tenant_id: 'tenant-1', task_id: 'task-1', station_id: 'station-2', station_code_snapshot: 'S02',
      station_name_snapshot: '后横梁装配', bol_version: 1, seq_no: 2, membership_status: 'active' },
    { tenant_id: 'tenant-1', task_id: 'task-1', station_id: 'station-4', station_code_snapshot: 'M01',
      station_name_snapshot: '纯设备工位', bol_version: 2, seq_no: 3, membership_status: 'active',
      operation_mode: 'machine_only' },
    { tenant_id: 'tenant-1', task_id: 'task-1', station_id: 'station-3', station_code_snapshot: 'S03',
      station_name_snapshot: '未选工位', bol_version: 1, seq_no: 3, membership_status: 'active' },
  ];
  let stationFindCalls = 0;
  const repositories = {
    TaskStation: { find: async () => links },
    DecompositionSegment: { find: async () => [] },
    Station: { find: async () => {
      stationFindCalls += 1;
      return stationFindCalls === 1
        ? [
          { station_id: 'station-1', station_code: 'S01', name: '前横梁装配' },
          { station_id: 'station-2', station_code: 'S02', name: '后横梁装配' },
        ]
        : [{ station_id: 'station-4', station_code: 'M01', name: '纯设备工位' }];
    } },
    Element: { find: async () => [
      element({ element_id: 'e1', station_id: 'station-1', seq: 1, cycle_id: 'c1', std_time: 4,
        machine_desc: '设备压合', machine_start_ms: 1000, machine_end_ms: 2250 }),
      element({ element_id: 'e1-cycle-2', station_id: 'station-1', seq: 1, cycle_id: 'c2', std_time: 6 }),
      element({ element_id: 'machine-c1', station_id: 'station-1', seq: 3, cycle_id: 'c1',
        actor_kind: 'machine', type: '机器自动', desc: '设备自动压合', dur_s: 2, std_time: 0 }),
      element({ element_id: 'machine-c2', station_id: 'station-1', seq: 3, cycle_id: 'c2',
        actor_kind: 'machine', type: '机器自动', desc: '设备自动压合', dur_s: 4, std_time: 0 }),
      element({ element_id: 'e-variant', station_id: 'station-1', seq: 2, cycle_id: 'c2',
        type: '检查', desc: '循环新增检查动作', dur_s: 2, std_time: 4 }),
      element({ element_id: 'e1-excluded', station_id: 'station-1', seq: 1, cycle_id: 'c3', std_time: 99 }),
      element({ element_id: 'e2', station_id: 'station-2', bol_version: 1, type: '走动',
        desc: '移送部件至下一工位', dur_s: 1.5, std_time: 1.72 }),
      element({ element_id: 'machine-only-c1', station_id: 'station-4', seq: 1, cycle_id: 'machine-cycle-1',
        actor_kind: 'machine', type: '机器自动', desc: '设备压合', start_ms: 1000, dur_s: 2, std_time: 0 }),
      element({ element_id: 'machine-only-c2', station_id: 'station-4', seq: 1, cycle_id: 'machine-cycle-2',
        actor_kind: 'machine', type: '机器自动', desc: '设备压合', start_ms: 11000, dur_s: 6, std_time: 0 }),
      element({ element_id: 'old', station_id: 'station-1', bol_version: 1, seq: 2,
        desc: '旧版本动作', std_time: 8 }),
      element({ element_id: 'ai', station_id: 'station-1', source: 'ai_assisted', seq: 3,
        desc: 'AI动作', std_time: 9 }),
      element({ element_id: 'unselected', station_id: 'station-3', seq: 4 }),
    ] },
    Line: { findOne: async () => ({ name: '装配线', product_type: 'BLTS', product_project: 'P-OLD' }) },
    CycleObservation: { find: async () => [
      { cycle_id: 'c1', station_id: 'station-1', bol_version: 2, cycle_no: 1, start_ms: 0, end_ms: 10000, good_qty: 1, status: 'normal', include_in_stats: 1 },
      { cycle_id: 'c2', station_id: 'station-1', bol_version: 2, cycle_no: 2, start_ms: 10000, end_ms: 20000, good_qty: 1, status: 'normal', include_in_stats: 1 },
      { cycle_id: 'c3', station_id: 'station-1', bol_version: 2, cycle_no: 3, start_ms: 20000, end_ms: 30000, good_qty: 1, status: 'abnormal', include_in_stats: 0 },
      { cycle_id: 'machine-cycle-1', station_id: 'station-4', bol_version: 2, cycle_no: 1,
        start_ms: 0, end_ms: 10000, good_qty: 1, status: 'normal', include_in_stats: 1 },
      { cycle_id: 'machine-cycle-2', station_id: 'station-4', bol_version: 2, cycle_no: 2,
        start_ms: 10000, end_ms: 20000, good_qty: 1, status: 'normal', include_in_stats: 1 },
    ] },
  };
  const ds = {
    getRepository: (entity) => {
      const repository = repositories[entity.name];
      assert.ok(repository, `unexpected repository ${entity.name}`);
      return repository;
    },
    query: async (sql, params) => {
      assert.match(sql, /SELECT TOP 1 program_number, program_description, customer, topline_status, irs_location/);
      assert.match(sql, /FROM CMC\.dbo\.cbco_records/);
      assert.match(sql, /ORDER BY year DESC, id DESC/);
      assert.deepEqual(params, ['P-2026-001']);
      return [{
        program_number: 'P-2026-001',
        program_description: 'CMC 项目名称',
        customer: 'CMC 客户',
        topline_status: 'CMC Type',
        irs_location: 'CMC 客户地点',
      }];
    },
  };
  const service = new BolCurrentExportService(
    ds,
    { assertTaskReadable: async () => task },
    { getActive: () => ({ json: { groups: [] } }) },
  );
  const result = await service.export('task-1', 'station-1,station-2', {
    tenantId: 'tenant-1', username: 'tester', displayName: '测试员',
  });
  assert.equal(result.stationCount, 2);
  assert.equal(result.actionCount, 4);
  assert.equal(result.projectInfoFound, true);

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(result.buffer);
  assert.equal(workbook.worksheets.length, 9, 'the supplemental machine detail sheet is additive');
  assert.equal(workbook.worksheets[workbook.worksheets.length - 1].name, '设备并行明细');
  const archive = await JSZip.loadAsync(result.buffer);
  assert.equal(Object.keys(archive.files).filter((name) => /^xl\/charts\/chart\d+\.xml$/.test(name)).length, 4,
    'all original BOL charts remain present with the additional worksheet');
  const wct = workbook.getWorksheet('Assembly WCT');
  assert.equal(wct.getCell('E8').value, 5, 'included cycles are averaged into one WCT action');
  assert.equal(wct.getCell('F8').value, 1.25, 'human-machine interval is recorded beside the person action');
  assert.equal(wct.getCell('D8').value, '取出工件并装入工装', 'the first included cycle supplies the action description');
  assert.equal(wct.getCell('D10').value, '【循环变体】循环新增检查动作');
  assert.equal(wct.getCell('E10').value, 0, 'low-coverage variant remains visible but is excluded from standard time');
  assert.equal(wct.getCell('F12').value, 3, 'human-machine independent device time is recorded as Machine');
  assert.equal(wct.getCell('G16').value, 1.72);
  assert.equal(wct.getCell('B16').value, 'S02');
  assert.equal(wct.getCell('B18').value, null, 'unselected stations and old versions are excluded');
  const overview = workbook.getWorksheet('Overview BOL');
  assert.equal(overview.getCell('J4').value, 'CMC 项目名称');
  assert.equal(overview.getCell('J5').value, 'CMC Type');
  assert.equal(overview.getCell('J6').value, 'CMC 客户');
  assert.equal(overview.getCell('AF4').value, 'P-2026-001');
  assert.equal(overview.getCell('AF5').value, 'CMC Type');
  assert.equal(overview.getCell('AF6').value, 'CMC 客户地点');
  const sos = workbook.getWorksheet('Assembly SOS');
  assert.equal(sos.getCell('B5').value, 'S01');
  assert.equal(sos.getCell('B6').value, 'S02');
  assert.equal(sos.getCell('F5').value, 'O');
  assert.equal(sos.getCell('G6').value, 'O');
  assert.doesNotMatch(sos.getCell('D5').value.formula, /'Assembly WCT'!\$F/,
    'human-machine records are not added to station CT');

  const machineOnlyResult = await service.export('task-1', 'station-4', {
    tenantId: 'tenant-1', username: 'tester', displayName: '测试员',
  });
  const machineOnlyWorkbook = new ExcelJS.Workbook();
  await machineOnlyWorkbook.xlsx.load(machineOnlyResult.buffer);
  assert.equal(machineOnlyWorkbook.getWorksheet('Assembly WCT').getCell('F8').value, 4,
    'pure machine samples are normalized by good quantity');
  const machineOnlySos = machineOnlyWorkbook.getWorksheet('Assembly SOS');
  assert.equal(machineOnlySos.getCell('B5').value, 'M01');
  assert.equal(machineOnlySos.getCell('D5').value, 4, 'pure machine cycle CT is written to SOS');
  assert.equal(machineOnlySos.getCell('F5').value, null, 'pure machine station has no operator mark');
  const machineDetails = workbook.getWorksheet('设备并行明细');
  assert.equal(machineDetails.getCell('A6').value, 'S01');
  assert.equal(machineDetails.getCell('C6').value, 1);
  assert.equal(machineDetails.getCell('E6').value, '拿取');
  assert.equal(machineDetails.getCell('L6').value, '人员附属设备区间');
  assert.equal(machineDetails.getCell('H6').value, '设备压合');
  assert.equal(machineDetails.getCell('K6').value, 1.25);
  assert.equal(machineDetails.getCell('C7').value, '样本归一');
  assert.equal(machineDetails.getCell('E7').value, '—');
  assert.equal(machineDetails.getCell('L7').value, '独立设备主体 · 样本归一');
  assert.equal(machineDetails.getCell('H7').value, '设备自动压合');
  assert.equal(machineDetails.getCell('I7').value, '—');
  assert.equal(machineDetails.getCell('K7').value, 3, 'independent machine samples are normalized, not summed');
  assert.equal(machineDetails.getCell('E3').value, 1.25, 'parallel interval summary excludes normalized machine samples');

}

async function extendedSosContract() {
  const stations = Array.from({ length: 40 }, (_, index) => ({
    code: `S${String(index + 1).padStart(2, '0')}`,
    name: `工位${index + 1}`,
    actions: [action()],
  }));
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await buildBolWorkbook(templatePath, {
    programName: '',
    programType: '',
    customer: '',
    programId: '',
    status: '',
    customerLocation: '',
    stations,
  }));
  const sos = workbook.getWorksheet('Assembly SOS');
  assert.equal(sos.getCell('B43').value, 'S39');
  assert.equal(sos.getCell('B44').value, 'S40');
  assert.equal(sos.getCell('AS4').value, 40);
  assert.equal(sos.getCell('AS44').value, 'O');
  assert.equal(sos.getCell('D45').value.formula, 'SUM(D5:D44)');
  assert.equal(sos.getCell('B45').value, 'Total');
  assert.equal(sos.getCell('B46').value, 'Bottleneck CT');
  assert.equal(sos.getCell('B47').value, 'Bottleneck CT- Actual CT');
}

async function main() {
  await workbookContract();
  await serviceContract();
  await extendedSosContract();
  console.log('BOL current export workbook contract: PASS');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
