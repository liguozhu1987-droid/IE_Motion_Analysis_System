const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  estimateTaskLineBenefit,
  summarizeLineScenario,
} = require('../dist/src/modules/compare/line-scenario-engine');
const { getFactoryHourlyRate } = require('../dist/src/modules/compare/engine');
const { CompareService } = require('../dist/src/modules/compare/compare.service');
const { SettingsController } = require('../dist/src/modules/settings/settings.controller');
const { AnalysisService } = require('../dist/src/modules/analysis/analysis.service');
const { DecompositionTask } = require('../dist/src/entities/decomposition-task.entity');
const { Element } = require('../dist/src/entities/element.entity');
const { ImprovementCase } = require('../dist/src/entities/improvement-case.entity');
const { Line } = require('../dist/src/entities/line.entity');
const { Station } = require('../dist/src/entities/station.entity');
const { TaskStation } = require('../dist/src/entities/task-station.entity');
const { CycleObservation } = require('../dist/src/entities/cycle-observation.entity');
const { DecompositionSegment } = require('../dist/src/entities/decomposition-segment.entity');

const row = (station, status, before, after) => ({
  station_id: station,
  station_code: station,
  station_name: station,
  seq_no: 1,
  baseline_version: 1,
  baseline_origin: 'task',
  after_version: status === 'reused' ? 1 : 2,
  status,
  before,
  after,
  quality: {
    before: { sample_count: null, outlier_count: 0 },
    after: { sample_count: null, outlier_count: 0 },
  },
  delta_ct: before.ct - after.ct,
  element_comparison: null,
});

const rows = [
  row('A', 'retested',
    { ct: 130, va: 80, rnva: 30, nva: 20 },
    { ct: 90, va: 60, rnva: 20, nva: 10 }),
  row('B', 'reused',
    { ct: 100, va: 50, rnva: 30, nva: 20 },
    { ct: 100, va: 50, rnva: 30, nva: 20 }),
  row('C', 'retested',
    { ct: 80, va: 40, rnva: 20, nva: 20 },
    { ct: 90, va: 45, rnva: 25, nva: 20 }),
];

const result = summarizeLineScenario(rows);
assert.equal(result.before.total_ct_s, 310);
assert.equal(result.after.total_ct_s, 280);
assert.equal(result.before.bottleneck_ct_s, 130);
assert.equal(result.after.bottleneck_ct_s, 100);
assert.equal(result.before.balance_rate, 79.5);
assert.equal(result.after.balance_rate, 93.3);
assert.equal(result.delta.work_content_s, 30);
assert.equal(result.delta.bottleneck_ct_s, 30);
assert.equal(result.delta.balance_rate_pp, 13.8);
assert.equal(result.delta.va_s, -15);
assert.equal(rows[2].delta_ct, -10);
assert.deepEqual(result.coverage, {
  station_count: 3,
  retested_count: 2,
  reused_count: 1,
  retested_pct: 66.7,
});
assert.equal(result.before.bottlenecks[0].station_code, 'A');
assert.equal(result.after.bottlenecks[0].station_code, 'B');

const empty = summarizeLineScenario([]);
assert.equal(empty.before.balance_rate, 0);
assert.equal(empty.after.balance_rate, 0);
assert.equal(empty.coverage.station_count, 0);

assert.deepEqual(
  getFactoryHourlyRate({
    factories: [{ factory_code: 'F1', rate_yuan_per_hour: 45 }],
  }, 'f1'),
  { rate_yuan_per_hour: 45, configured_by: null, configured_at: null },
);
assert.equal(getFactoryHourlyRate({ factories: [{ factory_code: 'F1', rate_yuan_per_hour: 0 }] }, 'F1'), null);
assert.equal(getFactoryHourlyRate({ factories: [{ factory_code: 'F1', rate_yuan_per_hour: 45 }] }, 'F2'), null);
assert.equal(getFactoryHourlyRate({ lines: [{ line_id: 'L1', rate_yuan_per_hour: 45 }] }, 'F1'), null);
const taskBenefit = estimateTaskLineBenefit(result.delta.bottleneck_ct_s, 250000, 50, 2027);
assert.equal(taskBenefit.saved_s_per_unit, 30);
assert.equal(taskBenefit.annual_volume, 250000);
assert.equal(taskBenefit.annual_saved_hours, 2083.33);
assert.equal(taskBenefit.rate_yuan_per_hour, 50);
assert.equal(taskBenefit.annual_yuan, 104166.67);
const hoursWithoutRate = estimateTaskLineBenefit(30, 250000, null, 2027);
assert.equal(hoursWithoutRate.annual_saved_hours, 2083.33);
assert.equal(hoursWithoutRate.rate_yuan_per_hour, null);
assert.equal(hoursWithoutRate.annual_yuan, null);
assert.equal(estimateTaskLineBenefit(-10, 120000, 45, 2027).annual_yuan, -15000);
assert.equal(estimateTaskLineBenefit(30, 0, 45, 2027).annual_yuan, 0);
assert.throws(() => estimateTaskLineBenefit(30, -1, 45, 2027), RangeError);

const compareService = fs.readFileSync(
  path.join(__dirname, '..', 'src', 'modules', 'compare', 'compare.service.ts'),
  'utf8',
);
assert.match(compareService, /FROM CMC\.dbo\.cbco_records\s+WHERE program_number = @0 AND \[Year\] = @1/);
assert.match(compareService, /SELECT TOP 1 \[Volume\] AS volume/);
assert.match(compareService, /project_number: projectNumber/);
assert.doesNotMatch(compareService, /estimateBenefit\(deltaCt/);

async function verifyTaskVolumeLookup() {
  const nextYear = new Date().getFullYear() + 1;
  const queries = [];
  const lineRepository = {
    findOne: async ({ where }) => {
      assert.equal(where.line_id, 'L1');
      return { factory_code: 'F1', product_project: 'P-1' };
    },
  };
  const service = Object.assign(Object.create(CompareService.prototype), {
    ds: {
      query: async (sql, params) => {
        queries.push({ sql, params });
        return [{ volume: '250000' }];
      },
      getRepository: (entity) => {
        assert.equal(entity, Line);
        return lineRepository;
      },
    },
    rules: { getActive: () => ({ json: { factories: [{ factory_code: 'F1', rate_yuan_per_hour: 50 }] } }) },
    logger: { warn: () => {} },
  });

  const resolved = await service.taskLineBenefit(
    { task_id: 'task-1', line_id: 'L1', project_number: null },
    30,
  );
  assert.equal(queries.length, 1);
  assert.deepEqual(queries[0].params, ['P-1', nextYear]);
  assert.match(queries[0].sql, /FROM CMC\.dbo\.cbco_records/);
  assert.equal(resolved.benefit.annual_saved_hours, 2083.33);
  assert.equal(resolved.benefit.annual_yuan, 104166.67);

  const warnings = [];
  const unavailable = Object.assign(Object.create(CompareService.prototype), {
    ds: {
      query: async () => { throw new Error('CMC unavailable'); },
      getRepository: () => lineRepository,
    },
    rules: service.rules,
    logger: { warn: (message) => warnings.push(message) },
  });
  const failed = await unavailable.taskLineBenefit(
    { task_id: 'task-2', line_id: 'L1', project_number: 'P-1' },
    30,
  );
  assert.equal(failed.benefit, null);
  assert.match(failed.warnings[0], /CMC 查询不可用/);
  assert.equal(warnings.length, 1);

  const unmapped = Object.assign(Object.create(CompareService.prototype), {
    ds: {
      query: async () => [{ volume: '250000' }],
      getRepository: () => ({ findOne: async () => null }),
    },
    rules: service.rules,
    logger: { warn: () => {} },
  });
  const noFactoryRate = await unmapped.taskLineBenefit(
    { task_id: 'task-3', line_id: 'L1', project_number: 'P-1' },
    30,
  );
  assert.equal(noFactoryRate.benefit.annual_saved_hours, 2083.33);
  assert.equal(noFactoryRate.benefit.annual_yuan, null);
  assert.match(noFactoryRate.warnings.join(' '), /未关联 CMC 工厂/);

  const explicitNoProjectQueries = [];
  const explicitNoProject = Object.assign(Object.create(CompareService.prototype), {
    ds: {
      query: async (...args) => { explicitNoProjectQueries.push(args); return [{ volume: '250000' }]; },
      getRepository: () => lineRepository,
    },
    rules: service.rules,
    logger: { warn: () => {} },
  });
  const noProjectBenefit = await explicitNoProject.taskLineBenefit(
    { task_id: 'task-4', line_id: 'L1', project_number: null, no_project: true },
    30,
  );
  assert.equal(explicitNoProjectQueries.length, 0);
  assert.equal(noProjectBenefit.benefit, null);
  assert.match(noProjectBenefit.warnings.join(' '), /明确选择无 CMC 项目/);
}

async function verifyFactorySettingsContract() {
  const published = [];
  const rules = {
    getActive: () => ({
      json: {
        retained_setting: true,
        lines: [{ line_id: 'L1', daily_output: 1200, land_rate: 0.7 }],
        by_line: { L1: { rate_yuan_per_hour: 30, daily_output: 1200 } },
        factories: [{ factory_code: 'OLD', rate_yuan_per_hour: 30 }],
      },
    }),
    publish: async (code, json, username) => {
      published.push({ code, json, username });
      return { rule_set_id: 'benefit-v2', version: '2' };
    },
  };
  const controller = new SettingsController(rules, {
    query: async (sql) => {
      assert.match(sql, /FROM CMC\.dbo\.factories/);
      return [{ factory_id: '7', factory_code: 'F1', factory_name: 'Factory One' }];
    },
  });

  assert.deepEqual(await controller.getBenefitFactories(), [
    { factory_id: 7, factory_code: 'F1', factory_name: 'Factory One' },
  ]);
  const factories = [{ factory_code: 'F1', rate_yuan_per_hour: 55 }];
  const response = await controller.putParams({ factories }, { user: { username: 'ie-user' } });
  assert.equal(response.rule_set_id, 'benefit-v2');
  assert.equal(published[0].code, 'benefit_params');
  assert.equal(published[0].username, 'ie-user');
  assert.deepEqual(published[0].json, {
    retained_setting: true,
    factories,
    note: '仅配置工厂小时费率；年节省工时按任务年度 Volume 与瓶颈 CT 节省计算，年化收益再乘工厂小时费率。',
  });
  assert.deepEqual(response.factories, factories);
  assert.equal(Object.prototype.hasOwnProperty.call((await controller.getParams()), 'lines'), false);
  await assert.rejects(
    () => controller.putParams({ factories: [...factories, ...factories] }, { user: { username: 'ie-user' } }),
    /重复/,
  );
  await assert.rejects(
    () => controller.putParams({ factories: [{ factory_code: 'F1', rate_yuan_per_hour: 0 }] }, { user: { username: 'ie-user' } }),
    /小时费率必须大于 0/,
  );
  await assert.rejects(
    () => controller.putParams({ factories: undefined }, { user: { username: 'ie-user' } }),
    /工厂小时费率必须是数组/,
  );
}

async function verifyOriginalBaselineFallback() {
  const task = {
    task_id: 'DT-2026-001',
    task_no: 'DT-2026-001',
    tenant_id: 'DEFAULT',
    line_id: 'L1',
    status: 'active',
    project_no_snapshot: null,
    name: 'Scenario test',
  };
  const originalTask = {
    task_id: 'DT-LEGACY',
    task_no: 'DT-LEGACY',
    tenant_id: 'DEFAULT',
    line_id: 'L1',
    round_type: 'legacy',
  };
  const station = {
    station_id: 'station-1',
    station_code: 'ST001',
    name: 'Fixture station',
    line_id: 'L1',
    tenant_id: 'DEFAULT',
    tt: 60,
  };
  const currentLink = {
    task_id: task.task_id,
    station_id: station.station_id,
    tenant_id: 'DEFAULT',
    station_code_snapshot: 'ST001',
    station_name_snapshot: 'Fixture station',
    bol_version: 1,
    operation_mode: 'human_machine',
    seq_no: 1,
    membership_status: 'active',
  };
  const originalLink = { ...currentLink, task_id: originalTask.task_id };
  const currentVersions = [
    { station_id: station.station_id, version: 2, element_count: 2, ai_count: 0 },
  ];
  const originalVersions = [
    { station_id: station.station_id, version: 1, element_count: 2, ai_count: 0 },
  ];
  let originalTasks = [originalTask];
  const repository = (entity) => {
    if (entity === DecompositionTask) {
      return {
        findOne: async () => task,
        find: async () => originalTasks,
      };
    }
    if (entity === TaskStation) {
      return {
        find: async ({ where }) => where.task_id === originalTask.task_id ? [originalLink] : [currentLink],
      };
    }
    if (entity === Station) return { find: async () => [station] };
    if (entity === Line) {
      return { findOne: async () => ({ product_project: 'P-LINE', factory_code: 'F1' }) };
    }
    if (entity === Element) {
      return {
        createQueryBuilder: () => {
          let queryTaskId = '';
          const builder = {
            select() { return this; },
            addSelect() { return this; },
            where(_sql, params) { queryTaskId = params.taskId; return this; },
            andWhere() { return this; },
            groupBy() { return this; },
            addGroupBy() { return this; },
            getRawMany: async () => queryTaskId === task.task_id ? currentVersions : originalVersions,
          };
          return builder;
        },
      };
    }
    if (entity === ImprovementCase) {
      return {
        createQueryBuilder: () => {
          const builder = {
            select() { return this; },
            where() { return this; },
            andWhere() { return this; },
            orderBy() { return this; },
            addOrderBy() { return this; },
            getMany: async () => [],
          };
          return builder;
        },
      };
    }
    throw new Error(`Unexpected repository ${entity.name}`);
  };
  const analysisCalls = [];
  const service = Object.assign(Object.create(CompareService.prototype), {
    scope: { resolveCurrent: async () => ({ task_id: task.task_id }) },
    ds: { getRepository: repository },
    stations: { assertReadableInTask: async () => {} },
    stationRepo: { findOne: async () => station },
    analysis: {
      analyzeStationAtVersion: async (_station, version, sourceTaskId, _source, operationMode) => {
        analysisCalls.push({ version, sourceTaskId, operationMode });
        const ct = sourceTaskId === originalTask.task_id ? 100 : 80;
        return {
          metrics: { ct, va: ct * 0.6, rnva: ct * 0.25, nva: ct * 0.15, element_count: 2, outlier_count: 0 },
          elements: [
            { element_id: `${sourceTaskId}-1`, seq: 1, type: 'Move', desc: 'Place part', std_time: ct * 0.6, va_effective: 'VA', outlier_flag: 0 },
          ],
          cycle_metrics: { sample_count: 3 },
        };
      },
    },
    impRepo: { find: async () => [] },
    taskLineBenefit: async () => ({ benefit: null, warnings: [] }),
  });

  const options = await service.lineScenarioOptions(station.station_id, task.task_id, { tenantId: 'DEFAULT' });
  assert.equal(options.task.project_number, 'P-LINE');
  task.project_no_snapshot = 'P-SNAPSHOT';
  const taskSnapshotOptions = await service.lineScenarioOptions(station.station_id, task.task_id, { tenantId: 'DEFAULT' });
  assert.equal(taskSnapshotOptions.task.project_number, 'P-SNAPSHOT');
  task.project_no_snapshot = '-';
  const lineFallbackOptions = await service.lineScenarioOptions(station.station_id, task.task_id, { tenantId: 'DEFAULT' });
  assert.equal(lineFallbackOptions.task.project_number, 'P-LINE');
  task.project_no_snapshot = null;
  assert.equal(options.stations[0].baseline_origin, 'original');
  assert.deepEqual(options.stations[0].available_versions, [1, 2]);
  assert.equal(Object.hasOwn(options.stations[0], 'baseline_source_task_id'), false);

  const reused = await service.computeLineScenario(station.station_id, task.task_id, {
    source: 'manual',
    selections: [{ station_id: station.station_id, after_version: 1 }],
  }, { tenantId: 'DEFAULT' });
  assert.equal(reused.rows[0].status, 'reused');
  assert.equal(reused.rows[0].baseline_origin, 'original');
  assert.equal(reused.rows[0].before.ct, 100);
  assert.equal(reused.rows[0].after.ct, 100);
  assert.match(reused.warnings.join(' '), /读取对应原始 BOL/);

  analysisCalls.length = 0;
  const retested = await service.computeLineScenario(station.station_id, task.task_id, {
    source: 'manual',
    selections: [{ station_id: station.station_id, after_version: 2 }],
  }, { tenantId: 'DEFAULT' });
  assert.equal(retested.rows[0].status, 'retested');
  assert.equal(retested.rows[0].baseline_origin, 'original');
  assert.equal(retested.rows[0].delta_ct, 20);
  assert.equal(retested.task.project_number, 'P-LINE');
  assert.equal(retested.rows[0].element_comparison.pairing_rate, 100);
  assert.deepEqual(analysisCalls.map((call) => call.sourceTaskId), [originalTask.task_id, task.task_id]);
  assert.ok(analysisCalls.every((call) => call.operationMode === 'human_machine'));

  originalTasks = [originalTask, { ...originalTask, task_id: 'DT-LEGACY-AMBIGUOUS' }];
  await assert.rejects(
    () => service.lineScenarioOptions(station.station_id, task.task_id, { tenantId: 'DEFAULT' }),
    /多个历史归集任务，无法确定原始 BOL 来源/,
  );
  originalTasks = [originalTask];
  originalVersions.splice(0);
  await assert.rejects(
    () => service.lineScenarioOptions(station.station_id, task.task_id, { tenantId: 'DEFAULT' }),
    /任务和原始 BOL 中都没有可比较的要素数据/,
  );
}

async function verifyMachineOnlyVersionMetrics() {
  const taskId = 'machine-task';
  const station = {
    station_id: 'machine-station',
    station_code: 'PA20',
    name: 'PDF焊接测试',
    tt: 60,
  };
  const taskLink = {
    task_id: taskId,
    station_id: station.station_id,
    bol_version: 1,
    operation_mode: 'machine_only',
  };
  const machineElements = [
    {
      element_id: 'machine-cycle-1', actor_kind: 'machine', cycle_id: 'cycle-1',
      start_ms: 1000, dur_s: 2, std_time: 0, outlier_flag: 0, va_class: 'NVA',
      type: '机器自动', desc: '焊接',
    },
    {
      element_id: 'machine-cycle-2', actor_kind: 'machine', cycle_id: 'cycle-2',
      start_ms: 11000, dur_s: 6, std_time: 0, outlier_flag: 0, va_class: 'NVA',
      type: '机器自动', desc: '焊接[VA改判|原:RNVA|新:NVA]',
    },
  ];
  let cycles = [];
  const service = Object.assign(Object.create(AnalysisService.prototype), {
    stationRepo: { findOne: async () => station },
    elementRepo: { find: async () => machineElements },
    scope: { resolveCurrent: async () => ({ task_id: taskId }) },
    ds: {
      getRepository: (entity) => {
        if (entity === TaskStation) return { findOne: async () => taskLink };
        if (entity === CycleObservation) return { find: async () => cycles };
        if (entity === DecompositionSegment) return { find: async () => [] };
        throw new Error(`Unexpected repository ${entity.name}`);
      },
    },
    rules: {
      getActive: (name) => ({
        json: name === 'va_rules' ? { types: [] } : { triggers: [] },
        version: 1,
      }),
    },
  });

  const assertMachineMetrics = (analysis) => {
    assert.equal(analysis.metrics.ct, 4);
    assert.equal(analysis.metrics.element_count, 2);
    assert.equal(analysis.metrics.va + analysis.metrics.rnva + analysis.metrics.nva, analysis.metrics.ct);
    assert.equal(analysis.metrics.rnva, 1, 'legacy unmarked machine NVA is treated as the old default RNVA');
    assert.equal(analysis.metrics.nva, 3, 'explicitly classified machine NVA is retained');
    assert.equal(analysis.metrics.nva_pct, 75);
  };
  assertMachineMetrics(await service.analyzeStationAtVersion(station, 1, taskId, 'manual'));
  assertMachineMetrics(await service.analyzeStationAtVersion(station, 2, taskId, 'manual'));
  assertMachineMetrics(await service.analyzeStation(station.station_id, taskId, 'manual'));

  cycles = [
    { cycle_id: 'cycle-1', cycle_no: 1, start_ms: 0, end_ms: 10000, status: 'normal', include_in_stats: 1, good_qty: 1 },
    { cycle_id: 'cycle-2', cycle_no: 2, start_ms: 10000, end_ms: 20000, status: 'normal', include_in_stats: 1, good_qty: 1 },
  ];
  const cycleAnalysis = await service.analyzeStationAtVersion(station, 1, taskId, 'manual');
  assertMachineMetrics(cycleAnalysis);
  assert.equal(cycleAnalysis.cycle_metrics.standard_ct_average, 4);

  const compareService = Object.assign(Object.create(CompareService.prototype), {
    prepareLineScenarioOptions: async () => ({
      source: 'manual',
      source_line: 'manual',
      task: { task_id: taskId, task_no: taskId, name: 'Machine station scenario', line_id: 'L1' },
      stations: [{
        station_id: station.station_id,
        station_code: station.station_code,
        station_name: station.name,
        seq_no: 1,
        baseline_version: 1,
        baseline_origin: 'task',
        baseline_source_task_id: taskId,
        operation_mode: 'machine_only',
        available_versions: [1],
      }],
    }),
    stationRepo: { findOne: async () => station },
    analysis: service,
    taskLineBenefit: async () => ({ benefit: null, warnings: [] }),
  });
  const lineScenario = await compareService.computeLineScenario(station.station_id, taskId, {
    source: 'manual',
    selections: [{ station_id: station.station_id, after_version: 1 }],
  }, { tenantId: 'DEFAULT' });
  assert.equal(lineScenario.rows[0].before.ct, 4);
  assert.equal(lineScenario.rows[0].before.va
    + lineScenario.rows[0].before.rnva
    + lineScenario.rows[0].before.nva, 4);
  assert.equal(lineScenario.rows[0].before.rnva, 1);
  assert.equal(lineScenario.rows[0].before.nva, 3);
}

verifyTaskVolumeLookup()
  .then(verifyFactorySettingsContract)
  .then(verifyOriginalBaselineFallback)
  .then(verifyMachineOnlyVersionMetrics)
  .then(() => console.log('PASS: line benefits, original baselines, and pure-machine version CT use the expected metrics'))
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
