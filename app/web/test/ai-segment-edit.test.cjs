const assert = require('assert');
const os = require('os');
const path = require('path');
const esbuild = require('esbuild');

const output = path.join(os.tmpdir(), `ie-ai-segment-edit-${process.pid}.cjs`);
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '../src/ai-segment/segment-edit.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: output,
  logLevel: 'silent',
});

try {
  const { isValidManualSegmentRange, nextCandidateId, normalizeSegmentBoundary, splitSegmentRangeAt } = require(output);
  let pass = 0;
  const ok = (name, condition) => {
    assert.ok(condition, name);
    pass += 1;
    console.log('  ok  ', name);
  };

  ok('人工片段 ID 跟随最大现有编号并避免冲突', nextCandidateId(['c1', 'C4', 'custom']) === 'c5');
  ok('起点不能越过终点且保留最小时长', normalizeSegmentBoundary(
    { start_ms: 200, end_ms: 500 }, 'start', 480, 1000, 100,
  ).start_ms === 400);
  ok('终点不能早于起点且保留最小时长', normalizeSegmentBoundary(
    { start_ms: 200, end_ms: 500 }, 'end', 210, 1000, 100,
  ).end_ms === 300);
  ok('边界不会超出视频时长', normalizeSegmentBoundary(
    { start_ms: 200, end_ms: 500 }, 'end', 2000, 900, 100,
  ).end_ms === 900);
  ok('人工新增片段接受满足最小时长的有效范围', isValidManualSegmentRange(0, 100, 100));
  ok('人工新增片段拒绝反向或过短范围', !isValidManualSegmentRange(200, 299, 100)
    && !isValidManualSegmentRange(300, 200, 100));
  const split = splitSegmentRangeAt({ start_ms: 1400, end_ms: 5200 }, 2600, 100);
  ok('拆分点生成首尾相接且保留原始时间范围的两段',
    split.left.start_ms === 1400 && split.left.end_ms === 2600
      && split.right.start_ms === 2600 && split.right.end_ms === 5200);
  ok('拆分拒绝片段端点和无法满足最短时长的播放头位置', (() => {
    for (const cut of [1400, 1499, 5101, 5200]) {
      try {
        splitSegmentRangeAt({ start_ms: 1400, end_ms: 5200 }, cut, 100);
        return false;
      } catch (error) {
        if (!(error instanceof RangeError)) return false;
      }
    }
    return true;
  })());

  console.log(`\n结果: ${pass} 通过 / 0 失败`);
} finally {
  delete require.cache[require.resolve(output)];
  require('fs').unlinkSync(output);
}
