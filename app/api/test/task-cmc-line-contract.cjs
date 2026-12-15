const assert = require('node:assert/strict');
const { TasksService } = require('../dist/src/modules/decomposition-tasks/tasks.service.js');
const { DecompositionTask } = require('../dist/src/entities/decomposition-task.entity.js');
const { Line } = require('../dist/src/entities/line.entity.js');
const { Station } = require('../dist/src/entities/station.entity.js');

const user = {
  tenantId: 'TENANT-1',
  userId: 'user-1',
  username: 'test-user',
  roles: [],
  dataScope: 'own',
};

function createService({ activeLines = [], projectRows = [], queryError = null } = {}) {
  const queries = [];
  const createdRows = [];
  const ds = {
    getRepository(entity) {
      if (entity === Line) return { findOne: async () => null };
      if (entity === Station) return { find: async () => [] };
      if (entity === DecompositionTask) return { create: (row) => { createdRows.push(row); return row; } };
      throw new Error(`Unexpected repository: ${entity.name}`);
    },
    async query(sql, params) {
      queries.push({ sql, params });
      if (queryError) throw queryError;
      return /project_line_allocations/.test(sql) ? projectRows : activeLines;
    },
    async transaction(callback) {
      return callback({
        getRepository(entity) {
          if (entity === DecompositionTask) return { save: async (row) => row };
          throw new Error(`Unexpected transaction repository: ${entity.name}`);
        },
      });
    },
  };
  const stations = {
    filterVisible: async () => [],
  };
  const rules = { snapshot: () => ({}) };
  const service = new TasksService(ds, stations, rules);
  service.nextTaskNo = async () => 'DT-2026-001';
  service.audit = async () => {};
  service.detail = async (taskId) => ({ task_id: taskId, status: 'draft', stations: [] });
  return { service, queries, createdRows };
}

async function main() {
  const lineId = 'SHFA9-A12';
  const active = createService({ activeLines: [{ code: lineId }] });
  const task = await active.service.create({
    line_id: lineId,
    name: 'CMC 产线空任务测试',
    station_ids: [],
    no_project: true,
  }, user);
  assert.equal(task.status, 'draft');
  assert.deepEqual(task.stations, []);
  assert.equal(active.queries.length, 1);
  assert.match(active.queries[0].sql, /FROM CMC\.dbo\.production_lines/);
  assert.match(active.queries[0].sql, /pl\.is_enabled = 1/);
  assert.deepEqual(active.queries[0].params, [lineId]);
  assert.equal(active.createdRows[0].project_no_snapshot, '__NO_CMC_PROJECT__');
  console.log('PASS: 无项目例外明确保存，启用的 CMC 产线可创建零工位草稿');

  const missingBinding = createService();
  await assert.rejects(
    missingBinding.service.create({ line_id: lineId, name: '缺少项目绑定', station_ids: [] }, user),
    (error) => error.getStatus?.() === 400,
  );
  assert.equal(missingBinding.queries.length, 0);
  console.log('PASS: 缺少项目号且未显式选择无项目时拒绝创建');

  const bound = createService({
    activeLines: [{ code: lineId }],
    projectRows: [{ program_number: 'P-2026-001' }],
  });
  await bound.service.create({
    line_id: lineId,
    name: '绑定项目任务',
    project_no_snapshot: 'P-2026-001',
    station_ids: [],
  }, user);
  assert.equal(bound.queries.length, 2);
  assert.deepEqual(bound.queries[1].params, [lineId, 'P-2026-001']);
  assert.match(bound.queries[1].sql, /project_line_allocations/);
  assert.equal(bound.createdRows[0].project_no_snapshot, 'P-2026-001');
  console.log('PASS: 选择的 CMC 项目号归属所选产线并保存快照');

  const wrongLineProject = createService({ activeLines: [{ code: lineId }] });
  await assert.rejects(
    wrongLineProject.service.create({
      line_id: lineId,
      name: '错误产线项目',
      project_no_snapshot: 'P-OTHER-LINE',
      station_ids: [],
    }, user),
    (error) => error.getStatus?.() === 400,
  );
  console.log('PASS: 不属于所选产线的 CMC 项目号被拒绝');

  const disabled = createService();
  await assert.rejects(
    disabled.service.create({ line_id: lineId, name: '停用产线', station_ids: [], no_project: true }, user),
    (error) => error.getStatus?.() === 400,
  );
  console.log('PASS: CMC 中不存在或停用的产线被拒绝');

  const unavailableError = new Error('CMC unavailable');
  const unavailable = createService({ queryError: unavailableError });
  await assert.rejects(
    unavailable.service.create({ line_id: lineId, name: 'CMC 不可用', station_ids: [], no_project: true }, user),
    (error) => error === unavailableError,
  );
  console.log('PASS: CMC 查询失败显式传播，不伪装成创建成功');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
