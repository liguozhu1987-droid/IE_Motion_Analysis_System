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

function createService({ activeLines = [], queryError = null } = {}) {
  const queries = [];
  const ds = {
    getRepository(entity) {
      if (entity === Line) return { findOne: async () => null };
      if (entity === Station) return { find: async () => [] };
      if (entity === DecompositionTask) return { create: (row) => row };
      throw new Error(`Unexpected repository: ${entity.name}`);
    },
    async query(sql, params) {
      queries.push({ sql, params });
      if (queryError) throw queryError;
      return activeLines;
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
  return { service, queries };
}

async function main() {
  const lineId = 'SHFA9-A12';
  const active = createService({ activeLines: [{ code: lineId }] });
  const task = await active.service.create({
    line_id: lineId,
    name: 'CMC 产线空任务测试',
    station_ids: [],
  }, user);
  assert.equal(task.status, 'draft');
  assert.deepEqual(task.stations, []);
  assert.equal(active.queries.length, 1);
  assert.match(active.queries[0].sql, /FROM CMC\.dbo\.production_lines/);
  assert.match(active.queries[0].sql, /pl\.is_enabled = 1/);
  assert.deepEqual(active.queries[0].params, [lineId]);
  console.log('PASS: 启用的 CMC 产线可在无本地工位时创建零工位草稿');

  const disabled = createService();
  await assert.rejects(
    disabled.service.create({ line_id: lineId, name: '停用产线', station_ids: [] }, user),
    (error) => error.getStatus?.() === 400,
  );
  console.log('PASS: CMC 中不存在或停用的产线被拒绝');

  const unavailableError = new Error('CMC unavailable');
  const unavailable = createService({ queryError: unavailableError });
  await assert.rejects(
    unavailable.service.create({ line_id: lineId, name: 'CMC 不可用', station_ids: [] }, user),
    (error) => error === unavailableError,
  );
  console.log('PASS: CMC 查询失败显式传播，不伪装成创建成功');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
