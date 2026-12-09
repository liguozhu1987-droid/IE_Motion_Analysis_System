const assert = require('node:assert/strict');
const { aggregateStationSegments, aggregateWorkSegments } = require('../dist/src/modules/elements/segment-metrics.js');

function makeSegment(segmentId, segmentNo, name, actionPrefix, actionCount) {
  const cycles = Array.from({ length: 10 }, (_, index) => ({
    cycle_id: `${segmentId}-cycle-${index + 1}`,
    segment_id: segmentId,
    cycle_no: index + 1,
    start_ms: index * 10000,
    end_ms: (index + 1) * 10000,
    good_qty: 1,
    status: 'normal',
    include_in_stats: 1,
  }));
  const elements = cycles.flatMap((cycle, cycleIndex) =>
    Array.from({ length: actionCount }, (_, actionIndex) => ({
      element_id: `${segmentId}-element-${cycleIndex + 1}-${actionIndex + 1}`,
      segment_id: segmentId,
      cycle_id: cycle.cycle_id,
      cycle_action_key: `${actionPrefix}-${actionIndex + 1}`,
      seq: actionIndex + 1,
      start_ms: cycle.start_ms + 100 + actionIndex * 100,
      dur_s: 1,
      std_time: 1,
      outlier_flag: 0,
      hand: actionPrefix,
      type: '装配',
      desc: `${name}动作${actionIndex + 1}`,
      va_class: 'VA',
    })));
  return {
    segment_id: segmentId,
    segment_no: segmentNo,
    segment_name: name,
    segment_kind: 'per_piece',
    include_in_ct: true,
    cycles,
    elements,
  };
}

const result = aggregateWorkSegments([
  makeSegment('right', 2, '右侧焊接', 'R', 6),
  makeSegment('left', 1, '左侧焊接', 'L', 8),
]);

assert.deepEqual(result.segments.map((segment) => segment.segment_name), ['左侧焊接', '右侧焊接']);
assert.deepEqual(result.segments.map((segment) => segment.metrics.sample_count), [10, 10]);
assert.deepEqual(result.segments.map((segment) => segment.actions.length), [8, 6]);
assert.equal(result.actions.length, 14);
assert.equal(result.standard_ct_average, 14);
assert.equal(result.composite_sample_count, null);
assert.equal(result.cv, null);
assert.ok(result.actions.slice(0, 8).every((action) => action.segment_id === 'left'));
assert.ok(result.actions.slice(8).every((action) => action.segment_id === 'right'));

const stationResult = aggregateStationSegments(
  result.segments.flatMap((segment) => segment.cycles),
  result.segments.flatMap((segment) => segment.elements),
  [],
  result.segments.map((segment) => ({
    segment_id: segment.segment_id,
    segment_no: segment.segment_no,
    segment_name: segment.segment_name,
    segment_kind: segment.segment_kind,
    include_in_ct: true,
  })),
);
assert.equal(stationResult.actions.length, 14);
assert.equal(stationResult.standard_ct_average, 14);
assert.deepEqual(stationResult.segments.map((segment) => segment.metrics.sample_count), [10, 10]);
assert.equal(aggregateStationSegments([], [], [], []), null);

const excluded = aggregateWorkSegments([
  { ...makeSegment('included', 1, '主作业', 'A', 1) },
  { ...makeSegment('excluded', 2, '参考段', 'B', 1), include_in_ct: false },
]);
assert.equal(excluded.actions.length, 2);
assert.equal(excluded.actions[1].counts_toward_station_ct, false);
assert.equal(excluded.standard_ct_average, 1);
const excludedStation = aggregateStationSegments(
  excluded.segments.flatMap((segment) => segment.cycles),
  excluded.segments.flatMap((segment) => segment.elements),
  [],
  excluded.segments.map((segment) => ({
    segment_id: segment.segment_id,
    segment_no: segment.segment_no,
    segment_name: segment.segment_name,
    segment_kind: segment.segment_kind,
    include_in_ct: segment.include_in_ct,
  })),
);
assert.equal(excludedStation.actions[1].counts_toward_standard_ct, false);
assert.equal(excludedStation.standard_ct_average, 1);

assert.throws(() => aggregateWorkSegments([
  makeSegment('duplicate', 1, '段一', 'A', 1),
  makeSegment('duplicate', 2, '段二', 'B', 1),
]), /IDs must be non-empty and unique/);

console.log('Segment metrics: PASS');
