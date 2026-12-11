const assert = require('node:assert/strict');
const {
  analyzeLineBalancePlan,
} = require('../dist/src/modules/line-balance-planning/planning-engine');
const {
  LineBalancePlanningService,
} = require('../dist/src/modules/line-balance-planning/line-balance-planning.service');
const {
  selectPlanningSourceElements,
} = require('../dist/src/modules/line-balance-planning/planning-source-elements');
const {
  derivePlanSourceActivities,
  projectDraftPlanItems,
} = require('../dist/src/modules/line-balance-planning/plan-source-activities');
const { makeBucketResolver } = require('../dist/src/modules/batch-export/time-buckets');
const {
  ENTITY_WRITE_BATCH_SIZE,
  SOURCE_SCOPE_BATCH_SIZE,
  splitIntoBatches,
} = require('../dist/src/modules/line-balance-planning/line-balance-planning-batches');
const { AllExceptionsFilter } = require('../dist/src/core/all-exceptions.filter');
const { PlanItemRemovalInput } = require('../dist/src/modules/line-balance-planning/line-balance-planning.dto');
const { validate } = require('class-validator');

const stations = [
  { station_id: 'station-a', station_code: 'A01', station_name: '预装', seq_no: 1 },
  { station_id: 'station-b', station_code: 'B01', station_name: '锁付', seq_no: 2 },
];
const operators = [
  { op_code: 'OP01', seq_no: 1, label: '跨工位作业员' },
  { op_code: 'OP02', seq_no: 2, label: null },
];
const items = [
  {
    item_id: 'item-1', station_id: 'station-a', op_code: 'OP01', time_category: 'work',
    standard_time_s: 30, station_order: 1, op_order: 1, parallel_group: null,
    wait_mode: null, operator_required: 0,
  },
  {
    item_id: 'item-2', station_id: 'station-a', op_code: 'OP01', time_category: 'machine',
    standard_time_s: 40, station_order: 2, op_order: 5, parallel_group: 'stage-1',
    wait_mode: null, operator_required: 0,
  },
  {
    item_id: 'item-3', station_id: 'station-a', op_code: 'OP02', time_category: 'work',
    standard_time_s: 10, station_order: 2, op_order: 1, parallel_group: 'stage-1',
    wait_mode: null, operator_required: 0,
  },
  {
    item_id: 'item-4', station_id: 'station-b', op_code: 'OP01', time_category: 'walk',
    standard_time_s: 15, station_order: 1, op_order: 2, parallel_group: null,
    wait_mode: null, walk_from_station_id: 'station-a', walk_to_station_id: 'station-b', operator_required: 0,
  },
  {
    item_id: 'item-5', station_id: 'station-b', op_code: 'OP01', time_category: 'wait',
    standard_time_s: 5, station_order: 2, op_order: 3, parallel_group: null,
    wait_mode: 'free_to_leave', operator_required: 0,
  },
  {
    item_id: 'item-6', station_id: 'station-b', op_code: 'OP01', time_category: 'wait',
    standard_time_s: 6, station_order: 3, op_order: 4, parallel_group: null,
    wait_mode: 'must_attend', operator_required: 0,
  },
  {
    item_id: 'item-7', station_id: 'station-a', op_code: 'OP01', time_category: 'machine',
    standard_time_s: 8, station_order: 3, op_order: 6, parallel_group: null,
    wait_mode: null, operator_required: 1,
  },
];

const result = analyzeLineBalancePlan(stations, operators, items, 50);
assert.equal(result.station_rows.find((row) => row.station_id === 'station-a').ct_s, 48);
assert.equal(result.station_rows.find((row) => row.station_id === 'station-b').ct_s, 26);
assert.equal(result.operator_rows.find((row) => row.op_code === 'OP01').workload_s, 59);
assert.equal(result.operator_rows.find((row) => row.op_code === 'OP01').category_s.wait, 6);
assert.equal(result.line_bottleneck_s, 59);
assert.equal(result.takt_load_pct, 118.0);
assert.equal(result.operator_rows.find((row) => row.op_code === 'OP01').is_bottleneck, true);
assert.equal(result.station_rows.find((row) => row.station_id === 'station-a').is_bottleneck, false);
const timeline = new Map(result.timeline.map((row) => [row.item_id, row]));
assert.deepEqual(timeline.get('item-2'), { item_id: 'item-2', start_s: 56, end_s: 96 });
assert.deepEqual(timeline.get('item-7'), { item_id: 'item-7', start_s: 96, end_s: 104 });
assert.equal(result.elapsed_s, 104);

const sourceBucketResolver = makeBucketResolver({
  groups: [{ level1: '规则等待', time_bucket: 'wait' }],
});
const sourceAction = (type, extra = {}) => ({
  element_id: 'element-a',
  type,
  desc: '动作描述',
  machine_desc: null,
  machine_start_ms: null,
  machine_end_ms: null,
  wait_mode: null,
  ...extra,
});
assert.equal(
  derivePlanSourceActivities(sourceAction('常规作业'), 4.25, sourceBucketResolver)[0].timeCategory,
  'work',
);
assert.equal(
  derivePlanSourceActivities(sourceAction('走动'), 4.25, sourceBucketResolver)[0].timeCategory,
  'walk',
);
assert.deepEqual(
  derivePlanSourceActivities(sourceAction('规则等待'), 4.25, sourceBucketResolver)[0],
  { timeCategory: 'wait', description: '动作描述', standardTime: 4.25, waitMode: 'free_to_leave' },
);
assert.equal(
  derivePlanSourceActivities(sourceAction('规则等待', { wait_mode: 'must_attend' }), 4.25, sourceBucketResolver)[0].waitMode,
  'must_attend',
);
assert.equal(
  derivePlanSourceActivities(sourceAction('机器自动'), 4.25, sourceBucketResolver)[0].timeCategory,
  'machine',
);
const workAndMachine = derivePlanSourceActivities(sourceAction('常规作业', {
  machine_desc: '设备压合',
  machine_start_ms: 1000,
  machine_end_ms: 2234,
}), 4.25, sourceBucketResolver);
assert.deepEqual(workAndMachine, [
  {
    timeCategory: 'work',
    description: '动作描述',
    standardTime: 4.25,
    waitMode: null,
  },
  {
    timeCategory: 'machine',
    description: '设备压合',
    standardTime: 1.234,
    waitMode: null,
  },
], 'device autonomous intervals generate a parallel Machine planning item');
const legacyDraftItem = {
  item_id: 'legacy-item',
  source_element_id: 'element-a',
  source_segment_id: null,
  source_seq: 4,
  description: '动作描述',
  station_id: 'station-a',
  station_code_snapshot: 'A01',
  station_name_snapshot: '预装',
  op_code: 'OP01',
  time_category: null,
  source_std_time_s: 4.25,
  standard_time_s: 4.25,
  activity_kind: 'cycle',
  frequency_qty: 1,
  frequency_unit: 'piece',
  station_order: 4,
  op_order: 4,
  parallel_group: null,
  wait_mode: null,
  walk_from_station_id: null,
  walk_to_station_id: null,
  operator_required: 0,
};
const projectedLegacyItem = projectDraftPlanItems(
  [legacyDraftItem],
  [sourceAction('常规作业', {
    machine_desc: '设备压合',
    machine_start_ms: 1000,
    machine_end_ms: 2234,
  })],
  sourceBucketResolver,
);
assert.deepEqual(projectedLegacyItem.map(({ time_category, standard_time_s }) => ({
  time_category, standard_time_s,
})), [
  { time_category: 'work', standard_time_s: 4.25 },
  { time_category: 'machine', standard_time_s: 1.234 },
]);
assert.equal(projectedLegacyItem[0].source_derived, true);
assert.equal(projectedLegacyItem[1].source_derived, true);
assert.equal(projectedLegacyItem[1].description, '设备压合');
assert.ok(projectedLegacyItem[0].parallel_group);
assert.equal(projectedLegacyItem[1].parallel_group, projectedLegacyItem[0].parallel_group);
const projectedLegacyAnalysis = analyzeLineBalancePlan(
  [stations[0]],
  [operators[0]],
  projectedLegacyItem.map((item) => ({
    item_id: item.item_id,
    station_id: item.station_id,
    op_code: item.op_code,
    time_category: item.time_category,
    standard_time_s: Number(item.standard_time_s),
    station_order: item.station_order,
    op_order: item.op_order,
    parallel_group: item.parallel_group,
    wait_mode: item.wait_mode,
    operator_required: Number(item.operator_required),
  })),
  50,
);
assert.equal(projectedLegacyAnalysis.station_rows[0].category_s.machine, 1.23);
assert.equal(projectedLegacyAnalysis.station_rows[0].ct_s, 4.25, 'projected Machine time stays outside station CT');
assert.equal(projectedLegacyAnalysis.operator_rows[0].workload_s, 4.25, 'projected Machine time stays outside OP workload');
const projectedExistingWork = projectDraftPlanItems(
  [{ ...legacyDraftItem, time_category: 'work' }],
  [sourceAction('常规作业', {
    machine_desc: '设备压合',
    machine_start_ms: 1000,
    machine_end_ms: 2234,
  })],
  sourceBucketResolver,
);
assert.deepEqual(
  projectedExistingWork.map(({ time_category, standard_time_s }) => ({ time_category, standard_time_s })),
  [
    { time_category: 'work', standard_time_s: 4.25 },
    { time_category: 'machine', standard_time_s: 1.234 },
  ],
  'an existing categorized draft row still projects its missing Machine interval',
);
const projectedExistingMachine = projectDraftPlanItems(
  [
    { ...legacyDraftItem, time_category: 'work' },
    {
      ...legacyDraftItem,
      item_id: 'existing-machine',
      time_category: 'machine',
      source_std_time_s: 1.234,
      standard_time_s: 1.234,
    },
  ],
  [sourceAction('常规作业', {
    machine_desc: '设备压合',
    machine_start_ms: 1000,
    machine_end_ms: 2234,
  })],
  sourceBucketResolver,
);
assert.equal(projectedExistingMachine.length, 2, 'existing Machine rows are not duplicated');
const projectedLegacyWait = projectDraftPlanItems(
  [{ ...legacyDraftItem, item_id: 'legacy-wait', time_category: null }],
  [sourceAction('规则等待')],
  sourceBucketResolver,
);
assert.equal(projectedLegacyWait[0].time_category, 'wait');
assert.equal(projectedLegacyWait[0].wait_mode, 'free_to_leave');
const projectedLegacyMachine = projectDraftPlanItems(
  [{ ...legacyDraftItem, item_id: 'legacy-machine', time_category: null }],
  [sourceAction('机器自动', {
    machine_desc: '设备压合',
    machine_start_ms: 1000,
    machine_end_ms: 2234,
  })],
  sourceBucketResolver,
);
assert.equal(projectedLegacyMachine.length, 1);
assert.equal(projectedLegacyMachine[0].time_category, 'machine');
assert.equal(projectedLegacyMachine[0].standard_time_s, 4.25);

const invalid = analyzeLineBalancePlan(stations, operators, [{
  ...items[3], item_id: 'bad-walk', walk_to_station_id: null,
}], 50);
assert.ok(invalid.issues.some((issue) => issue.code === 'walk-route-required'));

const cyclic = analyzeLineBalancePlan(stations, operators, [
  { ...items[0], item_id: 'cycle-a', station_order: 1, op_order: 2 },
  { ...items[0], item_id: 'cycle-b', station_order: 2, op_order: 1 },
], 50);
assert.ok(cyclic.issues.some((issue) => issue.code === 'dependency-cycle'));
assert.equal(cyclic.timeline.length, 0);

const largeSource = Array.from({ length: 1001 }, (_, index) => index);
const writeBatches = splitIntoBatches(largeSource, ENTITY_WRITE_BATCH_SIZE);
assert.deepEqual(writeBatches.map((batch) => batch.length), [
  80, 80, 80, 80, 80, 80, 80, 80, 80, 80, 80, 80, 41,
]);
assert.deepEqual(writeBatches.flat(), largeSource);
assert.ok(ENTITY_WRITE_BATCH_SIZE * 25 <= 2100);
assert.ok(SOURCE_SCOPE_BATCH_SIZE * 4 <= 2100);

const filterResponse = (error) => {
  const response = {
    statusCode: 0,
    body: null,
    status(statusCode) { this.statusCode = statusCode; return this; },
    json(body) { this.body = body; return body; },
  };
  const host = {
    switchToHttp: () => ({
      getRequest: () => ({ headers: {} }),
      getResponse: () => response,
    }),
  };
  new AllExceptionsFilter().catch(error, host);
  return response;
};
const missingPlanTable = filterResponse(new Error("Invalid object name 't_line_balance_plan'."));
assert.equal(missingPlanTable.statusCode, 503);
assert.match(missingPlanTable.body.detail, /缺少规划表 t_line_balance_plan/);
assert.doesNotMatch(missingPlanTable.body.detail, /Invalid object name/);

const queryFailure = new Error('Query failed');
queryFailure.driverError = { message: "Invalid object name 't_line_balance_plan_item'." };
const missingItemTable = filterResponse(queryFailure);
assert.equal(missingItemTable.statusCode, 503);
assert.match(missingItemTable.body.detail, /缺少规划表 t_line_balance_plan_item/);

async function testCloneUsesLatestSourceSnapshot() {
  const saved = new Map();
  const manager = {
    getRepository(entity) {
      return {
        async save(rows) {
          const current = saved.get(entity.name) ?? [];
          current.push(...(Array.isArray(rows) ? rows : [rows]));
          saved.set(entity.name, current);
        },
      };
    },
  };
  const dataSource = {
    getRepository() {
      return { count: async () => 1 };
    },
    transaction: (callback) => callback(manager),
  };
  const service = new LineBalancePlanningService(dataSource, {
    getActive: () => ({ json: { groups: [{ level1: '规则等待', time_bucket: 'wait' }] } }),
  });
  const task = { task_id: 'task-1' };
  const user = { tenantId: 'tenant-1', userId: 'user-1' };
  const source = {
    plan_id: 'plan-old',
    plan_name: '旧方案',
    source_fingerprint: 'fingerprint-old',
    takt_s: 55,
  };
  const oldStation = {
    station_id: 'station-a',
    station_code_snapshot: 'A01',
    station_name_snapshot: '预装',
    bol_version: 'v1',
    seq_no: 1,
  };
  const newStation = {
    station_id: 'station-pa10',
    station_code_snapshot: 'PA10PDF',
    station_name_snapshot: 'PA10PDF 焊接',
    bol_version: 'v1',
    seq_no: 2,
  };
  const sourceElement = (elementId, station, seq, description, type = '常规作业') => ({
    element_id: elementId,
    station_id: station.station_id,
    bol_version: station.bol_version,
    seq,
    segment_id: null,
    type,
    desc: description,
    std_time: 4,
    activity_kind: 'cycle',
    frequency_qty: 1,
    frequency_unit: 'piece',
    wait_mode: null,
    outlier_flag: 0,
  });
  const bundle = {
    operators: [{ op_code: 'OP01', seq_no: 1, label: '预装' }],
    stations: [
      { station_id: 'station-a', station_code: 'A01', station_name: '预装' },
      { station_id: 'station-pa10', station_code: 'PA10PDF', station_name: 'PA10PDF 焊接' },
    ],
    items: [{
      item_id: 'item-old',
      source_element_id: 'element-existing',
      source_segment_id: null,
      source_seq: 1,
      description: '原有作业',
      station_id: 'station-a',
      station_code_snapshot: 'A01',
      station_name_snapshot: '预装',
      op_code: 'OP01',
      time_category: 'work',
      source_std_time_s: 3,
      standard_time_s: 5,
      activity_kind: 'cycle',
      frequency_qty: 1,
      frequency_unit: 'piece',
      station_order: 3,
      op_order: 3,
      parallel_group: null,
      wait_mode: null,
      walk_from_station_id: null,
      walk_to_station_id: null,
      operator_required: 0,
    }],
  };
  const snapshot = {
    stations: [oldStation, newStation],
    elements: [
      sourceElement('element-existing', oldStation, 1, '当前原有作业', '规则等待'),
      sourceElement('element-pa10', newStation, 1, 'PA10 焊接作业'),
    ],
    cycles: [],
    fingerprint: 'fingerprint-latest',
    commonTakt: 60,
  };
  let detailCalls = 0;
  service.assertPlanEditor = async () => task;
  service.findPlan = async () => source;
  service.loadSourceSnapshot = async () => snapshot;
  service.detail = async (_taskId, requestedPlanId) => {
    detailCalls += 1;
    return detailCalls === 1 ? bundle : { plan: { plan_id: requestedPlanId } };
  };

  const result = await service.clone('task-1', 'plan-old', user);
  const clonedPlan = saved.get('LineBalancePlan')[0];
  const clonedOperators = saved.get('LineBalancePlanOp');
  const clonedItems = saved.get('LineBalancePlanItem');

  assert.notEqual(result.plan.plan_id, source.plan_id);
  assert.equal(clonedPlan.source_fingerprint, 'fingerprint-latest');
  assert.equal(clonedPlan.takt_s, 60);
  assert.equal(source.source_fingerprint, 'fingerprint-old', 'the original plan remains unchanged');
  assert.ok(clonedOperators.some((operator) =>
    operator.op_code === 'OP02' && operator.label === 'PA10PDF 焊接'));
  const refreshedExistingItem = clonedItems.find((item) => item.source_element_id === 'element-existing');
  assert.equal(refreshedExistingItem.op_code, 'OP01');
  assert.equal(refreshedExistingItem.description, '当前原有作业');
  assert.equal(refreshedExistingItem.source_std_time_s, 4);
  assert.equal(refreshedExistingItem.standard_time_s, 5, 'existing plan time adjustments are preserved');
  assert.equal(refreshedExistingItem.time_category, 'wait');
  assert.equal(refreshedExistingItem.wait_mode, 'free_to_leave');
  assert.ok(clonedItems.some((item) =>
    item.source_element_id === 'element-pa10' && item.station_id === 'station-pa10' && item.op_code === 'OP02'));
}

async function testRemovalReasonValidation() {
  const valid = Object.assign(new PlanItemRemovalInput(), {
    item_id: 'item-1',
    source_element_id: 'element-1',
    source_segment_id: null,
    source_seq: 1,
    description: '安装支架',
    station_id: 'station-1',
    op_code: 'OP01',
    time_category: 'work',
    standard_time_s: 12.5,
    reason: '重复动作，合并至上一项',
  });
  assert.deepEqual(await validate(valid), [], 'a removal with an explanatory reason is valid');

  const missingReason = Object.assign(new PlanItemRemovalInput(), {
    ...valid,
    reason: ' ',
  });
  const errors = await validate(missingReason);
  assert.ok(errors.some((error) => error.property === 'reason'), 'blank deletion reasons are rejected');
}

async function testSavingRemovalWritesQueryableAudit() {
  const { AuditLog } = require('../dist/src/entities/audit-log.entity');
  const { LineBalancePlan } = require('../dist/src/entities/line-balance-plan.entity');
  const { LineBalancePlanDependency } = require('../dist/src/entities/line-balance-plan-dependency.entity');
  const { LineBalancePlanItem } = require('../dist/src/entities/line-balance-plan-item.entity');
  const { LineBalancePlanOp } = require('../dist/src/entities/line-balance-plan-op.entity');
  const existing = {
    item_id: 'item-old',
    source_element_id: 'element-old',
    source_segment_id: null,
    source_seq: 1,
    description: '安装支架',
    station_id: 'station-a',
    station_code_snapshot: 'A01',
    station_name_snapshot: '预装',
    op_code: 'OP01',
    time_category: 'work',
    standard_time_s: 12.5,
  };
  const currentPlan = { plan_id: 'plan-1', task_id: 'task-1', tenant_id: 'tenant-1', status: 'draft', takt_s: 50 };
  const auditRows = [];
  const repository = (entity) => ({
    create: (value) => value,
    find: async () => entity === LineBalancePlanItem ? [existing] : [],
    findOne: async () => entity === LineBalancePlan ? currentPlan : null,
    save: async (value) => {
      if (entity === AuditLog) auditRows.push(...(Array.isArray(value) ? value : [value]));
    },
    delete: async () => undefined,
  });
  const manager = { getRepository: repository };
  const dataSource = {
    getRepository: repository,
    transaction: (callback) => callback(manager),
  };
  const service = new LineBalancePlanningService(dataSource, {});
  service.assertPlanEditor = async () => ({ task_id: 'task-1' });
  service.findPlan = async () => currentPlan;
  service.loadSourceSnapshot = async () => ({
    stations: [{
      station_id: 'station-a',
      station_code_snapshot: 'A01',
      station_name_snapshot: '预装',
    }],
    elements: [{ element_id: 'element-old' }],
    cycles: [],
    segments: [],
    fingerprint: 'fingerprint',
    commonTakt: 50,
  });
  service.makeOperator = (tenantId, planId, opCode, seqNo, label) => ({ tenant_id: tenantId, plan_id: planId, op_code: opCode, seq_no: seqNo, label });
  service.makeItem = (input) => ({ ...input, item_id: input.itemId ?? 'new-item' });
  service.buildDependencies = () => [];
  service.findDependencyCycle = () => null;
  service.detail = async () => ({ plan: currentPlan });

  const payload = {
    plan_name: '测试方案',
    takt_s: 50,
    operators: [{ op_code: 'OP01', seq_no: 1, label: null }],
    items: [],
    removed_items: [{
      item_id: 'item-old',
      source_element_id: 'element-old',
      source_segment_id: null,
      source_seq: 1,
      description: '安装支架',
      station_id: 'station-a',
      op_code: 'OP01',
      time_category: 'work',
      standard_time_s: 12.5,
      reason: '重复动作，合并至上一项',
    }],
  };
  const user = { tenantId: 'tenant-1', userId: 'user-1', username: 'operator-1' };
  await assert.rejects(
    service.save('task-1', 'plan-1', { ...payload, removed_items: [] }, user),
    /删除动作要素必须填写原因/,
  );
  assert.equal(auditRows.length, 0, 'missing reasons reject before the plan transaction');

  await service.save('task-1', 'plan-1', payload, user);

  assert.equal(auditRows.length, 1, 'the removal log is saved in the plan transaction');
  assert.equal(auditRows[0].action, 'line_balance_plan_item_remove');
  assert.equal(auditRows[0].task_id, 'task-1');
  assert.equal(auditRows[0].entity_id, 'plan-1');
  assert.equal(JSON.parse(auditRows[0].before_json).item.description, '安装支架');
  assert.equal(JSON.parse(auditRows[0].after_json).reason, '重复动作，合并至上一项');

  const { DecompositionTask } = require('../dist/src/entities/decomposition-task.entity');
  const historyFilters = [];
  const queryBuilder = {
    where: (...args) => { historyFilters.push(args); return queryBuilder; },
    andWhere: (...args) => { historyFilters.push(args); return queryBuilder; },
    orderBy: (...args) => { historyFilters.push(args); return queryBuilder; },
    skip: (value) => { historyFilters.push(['skip', value]); return queryBuilder; },
    take: (value) => { historyFilters.push(['take', value]); return queryBuilder; },
    getManyAndCount: async () => [auditRows, auditRows.length],
  };
  const historyService = new LineBalancePlanningService({
    getRepository(entity) {
      if (entity === DecompositionTask) {
        return { findOne: async () => ({ task_id: 'task-1', tenant_id: 'tenant-1', owner_user_id: 'user-1' }) };
      }
      if (entity === AuditLog) return { createQueryBuilder: () => queryBuilder };
      throw new Error(`Unexpected repository ${entity.name}`);
    },
  }, {});
  historyService.findPlan = async () => currentPlan;
  const history = await historyService.itemRemovalHistory('task-1', 'plan-1', '安装支架', 1, user);
  assert.equal(history.total, 1);
  assert.equal(history.items[0].description, '安装支架');
  assert.equal(history.items[0].reason, '重复动作，合并至上一项');
  assert.ok(historyFilters.some(([query]) => query === 'a.tenant_id = :tenantId'));
  assert.ok(historyFilters.some(([query]) => query === 'a.task_id = :taskId'));
  assert.ok(historyFilters.some(([query, params]) => query.includes('LIKE :search') && params.search === '%安装支架%'));
  assert.ok(historyFilters.some(([marker, value]) => marker === 'skip' && value === 0));
  assert.ok(historyFilters.some(([marker, value]) => marker === 'take' && value === 100));
}

function testPlanningUsesOneStandardCyclePerSegment() {
  const cycles = [];
  const elements = [];
  const addCycle = (id, segmentId, cycleNo, startMs, goodQty = 1) => {
    cycles.push({
      cycle_id: id,
      station_id: 'station-a',
      bol_version: 3,
      segment_id: segmentId,
      cycle_no: cycleNo,
      start_ms: startMs,
      end_ms: startMs + 10000,
      good_qty: goodQty,
      status: 'normal',
      include_in_stats: 1,
    });
  };
  const addElement = (id, cycleId, segmentId, seq, description, standardTime, actionKey, extra = {}) => {
    elements.push({
      element_id: id,
      station_id: 'station-a',
      bol_version: 3,
      segment_id: segmentId,
      cycle_id: cycleId,
      cycle_action_key: actionKey,
      seq,
      start_ms: seq * 1000,
      dur_s: standardTime,
      std_time: standardTime,
      outlier_flag: 0,
      type: '常规作业',
      hand: 'R',
      desc: description,
      va_class: 'VA',
      activity_kind: 'cycle',
      ...extra,
    });
  };
  addCycle('s1-c1', 'segment-1', 1, 0);
  addCycle('s1-c2', 'segment-1', 2, 10000, 2);
  addCycle('s1-c3', 'segment-1', 3, 20000);
  addCycle('s2-c1', 'segment-2', 1, 20000);
  addCycle('s2-c2', 'segment-2', 2, 30000);
  addElement('s1-a1', 's1-c1', 'segment-1', 1, '取料', 2, 's1-a1', {
    machine_desc: '设备压合', machine_start_ms: 1000, machine_end_ms: 3000,
  });
  addElement('s1-a2', 's1-c2', 'segment-1', 1, '取料', 6, 's1-a2', {
    machine_desc: '设备压合', machine_start_ms: 11000, machine_end_ms: 15000,
  });
  addElement('s1-a3', 's1-c3', 'segment-1', 1, '取料', 10, 's1-a3', {
    machine_desc: '设备压合', machine_start_ms: 21000, machine_end_ms: 27000,
  });
  addElement('s1-b1', 's1-c1', 'segment-1', 2, '放置', 3, 's1-b1');
  addElement('s1-b2', 's1-c2', 'segment-1', 2, '放置', 5, 's1-b2');
  addElement('s1-b3', 's1-c3', 'segment-1', 2, '放置', 7, 's1-b3');
  addElement('s1-extra', 's1-c2', 'segment-1', 3, '仅第二循环出现', 9, 'extra');
  addElement('s2-a1', 's2-c1', 'segment-2', 1, '检查', 10, 's2-a1');
  addElement('s2-a2', 's2-c2', 'segment-2', 1, '检查', 14, 's2-a2');
  addElement('unlinked', null, 'segment-1', 4, '未关联循环的历史动作', 1, null);
  addElement('periodic', null, 'segment-1', 5, '周期作业', 20, null, {
    activity_kind: 'periodic',
    frequency_qty: 2,
    frequency_unit: 'cycle',
  });

  const selected = selectPlanningSourceElements(elements, cycles);
  assert.equal(selected.length, 5, 'repeated cycles collapse, independent segments and standalone actions remain');
  const pooledAction = selected.find((element) => element.desc === '取料');
  assert.equal(pooledAction.std_time, 4.5);
  assert.equal(pooledAction.machine_interval_s, 3, 'machine intervals are normalized by included good quantity');
  assert.deepEqual(
    derivePlanSourceActivities(pooledAction, pooledAction.std_time, sourceBucketResolver)
      .map(({ timeCategory, standardTime }) => ({ timeCategory, standardTime })),
    [
      { timeCategory: 'work', standardTime: 4.5 },
      { timeCategory: 'machine', standardTime: 3 },
    ],
    'one cycle-based Work item and one normalized parallel Machine item are produced',
  );
  const seeded = new LineBalancePlanningService({}, {}).seedSourcePlan({
    stations: [{
      station_id: 'station-a',
      bol_version: 3,
      station_code_snapshot: 'A01',
      station_name_snapshot: '预装',
    }],
    elements: [pooledAction],
    cycles,
    segments: [],
    fingerprint: 'source',
    commonTakt: 50,
  }, 'tenant-1', 'plan-1', sourceBucketResolver);
  const plannedActionItems = seeded.items.filter((item) => item.source_element_id === pooledAction.element_id);
  assert.deepEqual(
    plannedActionItems.map(({ time_category, standard_time_s }) => ({ time_category, standard_time_s })),
    [
      { time_category: 'work', standard_time_s: 4.5 },
      { time_category: 'machine', standard_time_s: 3 },
    ],
    'initial plan seeding stores one normalized Work and Machine item, not one item per observed cycle',
  );
  const seededAnalysis = analyzeLineBalancePlan(
    [{ station_id: 'station-a', station_code: 'A01', station_name: '预装', seq_no: 1 }],
    seeded.operators,
    plannedActionItems,
    50,
  );
  assert.equal(seededAnalysis.station_rows[0].ct_s, 4.5, 'Machine intervals stay out of station CT');
  assert.equal(seededAnalysis.operator_rows[0].workload_s, 4.5, 'autonomous Machine intervals stay out of operator workload');
  assert.equal(seededAnalysis.timeline.length, 2, 'both Work and Machine remain visible in the schedule');
  assert.equal(selected.filter((element) => element.segment_id === 'segment-1' && element.desc === '放置').length, 1);
  assert.equal(selected.filter((element) => element.segment_id === 'segment-2' && element.desc === '检查').length, 1);
  assert.ok(selected.some((element) => element.element_id === 'unlinked'));
  assert.ok(selected.some((element) => element.element_id === 'periodic'));
  assert.ok(!selected.some((element) => element.element_id === 's1-extra'));
}

function testAlignedMachineAndPersonnelIntervalsKeepDistinctTimeBases() {
  const durations = [2, 4, 6];
  const goodQuantities = [1, 2, 1];
  const cycles = durations.map((_, index) => ({
    cycle_id: `aligned-cycle-${index + 1}`,
    station_id: 'station-a',
    bol_version: 3,
    segment_id: 'aligned-segment',
    cycle_no: index + 1,
    start_ms: index * 10000,
    end_ms: index * 10000 + 9000,
    good_qty: goodQuantities[index],
    status: 'normal',
    include_in_stats: 1,
  }));
  const elements = durations.map((duration, index) => {
    const startMs = cycles[index].start_ms + 1000;
    return {
      element_id: `aligned-element-${index + 1}`,
      station_id: 'station-a',
      bol_version: 3,
      segment_id: 'aligned-segment',
      cycle_id: cycles[index].cycle_id,
      cycle_action_key: 'aligned-action',
      seq: 1,
      start_ms: startMs,
      dur_s: duration,
      std_time: Math.round(duration * 1.1 * 1.15 * 100) / 100,
      outlier_flag: 0,
      type: '常规作业',
      hand: 'R',
      desc: '同区间作业',
      va_class: 'VA',
      activity_kind: 'cycle',
      rating: 1.1,
      allowance: 0.15,
      machine_desc: '设备运行',
      machine_start_ms: startMs,
      machine_end_ms: startMs + duration * 1000,
    };
  });

  const [action] = selectPlanningSourceElements(elements, cycles);
  assert.equal(action.dur_s, 3, 'person and machine intervals have identical per-good-quantity observed duration');
  assert.equal(action.machine_interval_s, 3, 'Machine time remains the raw interval duration without personnel factors');
  assert.equal(action.std_time, 3.8, 'personnel standard time applies rating and allowance to the same aligned intervals');
}

async function testDeleteDraftPlanSafety() {
  const makeService = (status, childCount) => {
    const deleted = [];
    const planRepo = {
      findOne: async () => ({ status }),
      count: async () => childCount,
      delete: async () => { deleted.push('LineBalancePlan'); return { affected: 1 }; },
    };
    const manager = {
      getRepository(entity) {
        if (entity.name === 'LineBalancePlan') return planRepo;
        return { delete: async () => { deleted.push(entity.name); } };
      },
    };
    const service = new LineBalancePlanningService({
      transaction: (callback) => callback(manager),
    }, {});
    service.assertPlanEditor = async () => ({});
    return { service, deleted };
  };

  const inReview = makeService('in_review', 0);
  await assert.rejects(inReview.service.deleteDraft('task-1', 'plan-1', { tenantId: 'tenant-1' }), /只有草稿方案可以删除/);
  assert.deepEqual(inReview.deleted, []);

  const referenced = makeService('draft', 1);
  await assert.rejects(referenced.service.deleteDraft('task-1', 'plan-1', { tenantId: 'tenant-1' }), /后续副本引用/);
  assert.deepEqual(referenced.deleted, []);

  const draft = makeService('draft', 0);
  assert.deepEqual(
    await draft.service.deleteDraft('task-1', 'plan-1', { tenantId: 'tenant-1' }),
    { plan_id: 'plan-1', deleted: true },
  );
  assert.deepEqual(draft.deleted, [
    'LineBalancePlanDependency',
    'LineBalancePlanItem',
    'LineBalancePlanOp',
    'LineBalancePlan',
  ]);
}

testCloneUsesLatestSourceSnapshot()
  .then(() => {
    testPlanningUsesOneStandardCyclePerSegment();
    testAlignedMachineAndPersonnelIntervalsKeepDistinctTimeBases();
    return testRemovalReasonValidation();
  })
  .then(() => {
    return testSavingRemovalWritesQueryableAudit();
  })
  .then(() => {
    return testDeleteDraftPlanSafety();
  })
  .then(() => console.log('Line balance planning source cycles, aligned machine/personnel time bases, clone refresh, required removal reasons, queryable audit, and draft deletion: PASS'))
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
