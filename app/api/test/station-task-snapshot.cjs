const assert = require('node:assert/strict');
const { StationsService } = require('../dist/src/modules/stations/stations.service.js');

const station = {
  station_id: 'station-1',
  station_code: 'ST-01',
  name: '当前工位名',
  version: 5,
  ct: 48,
  tt: 90,
};

function serviceWithLink(link) {
  return {
    get: async (stationId) => {
      assert.equal(stationId, station.station_id);
      return station;
    },
    ds: {
      getRepository: (table) => {
        assert.equal(table, 't_task_station');
        return {
          findOne: async ({ where }) => {
            assert.equal(where.task_id, 'task-1');
            assert.equal(where.station_id, station.station_id);
            return link;
          },
        };
      },
    },
  };
}

async function main() {
  const taskStation = await StationsService.prototype.getInTask.call(
    serviceWithLink({
      station_code_snapshot: 'ST-OLD',
      station_name_snapshot: '任务锁定工位名',
      bol_version: 2,
      ct_snapshot: 42,
      tt_snapshot: 81,
    }),
    station.station_id,
    'task-1',
  );
  assert.equal(taskStation.station_code, 'ST-OLD');
  assert.equal(taskStation.name, '任务锁定工位名');
  assert.equal(taskStation.version, 2);
  assert.equal(taskStation.ct, 42);
  assert.equal(taskStation.tt, 81);

  const fallbackStation = await StationsService.prototype.getInTask.call(
    serviceWithLink({ bol_version: 1, ct_snapshot: null, tt_snapshot: null }),
    station.station_id,
    'task-1',
  );
  assert.equal(fallbackStation.ct, station.ct);
  assert.equal(fallbackStation.tt, station.tt);

  await assert.rejects(
    StationsService.prototype.getInTask.call(serviceWithLink(null), station.station_id, 'task-1'),
    /不属于任务/,
  );
  console.log('Station task snapshot: PASS');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
