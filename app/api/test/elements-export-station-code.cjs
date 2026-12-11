const assert = require('node:assert/strict');
const path = require('node:path');

const DIST = path.resolve(__dirname, '..', 'dist', 'src');
const { ElementsService } = require(path.join(DIST, 'modules', 'elements', 'elements.service.js'));
const { parseCsv } = require(path.join(DIST, 'core', 'shared', 'csv.js'));

async function main() {
  const internalStationId = '65d49b6d85eb4661b1f73de3c88ed09c';
  const stationCode = 'BJFA1-ST01';
  const taskId = 'task-123';
  const service = Object.create(ElementsService.prototype);

  service.stations = {
    get: async (stationId) => {
      assert.equal(stationId, internalStationId);
      return { station_id: internalStationId, station_code: stationCode, version: 7 };
    },
  };
  service.scope = {
    resolveCurrent: async (stationId, selectedTaskId) => {
      assert.equal(stationId, internalStationId);
      assert.equal(selectedTaskId, taskId);
      return { task_id: taskId };
    },
  };
  service.repo = {
    find: async (where, options) => {
      assert.deepEqual(where, {
        station_id: internalStationId,
        bol_version: 7,
        task_id: taskId,
      });
      assert.deepEqual(options, { order: { seq: 'ASC' } });
      return [{
        seq: 1, hand: 'R', type: '装配', desc: '装配外壳', dur_s: 1,
        va_class: 'VA', outlier_flag: 0, rating: 1, allowance: 0.15,
        std_time: 1.15, start_ms: 0,
      }];
    },
  };

  const csv = await service.exportCsv(internalStationId, taskId);
  const rows = parseCsv(csv);
  assert.equal(rows[0][0], '工位编码');
  assert.equal(rows[1][0], stationCode);
  assert.notEqual(rows[1][0], internalStationId);
  console.log('单工位 CSV 工位编码回归通过');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
