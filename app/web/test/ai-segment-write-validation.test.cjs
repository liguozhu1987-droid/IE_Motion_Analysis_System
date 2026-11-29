const assert = require('assert');
const os = require('os');
const path = require('path');
const esbuild = require('esbuild');

const output = path.join(os.tmpdir(), `ie-ai-segment-write-${process.pid}.cjs`);
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '../src/ai-segment/write-payload.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: output,
  logLevel: 'silent',
});

try {
  const {
    buildAiSegmentElementPayload,
    findSameHandOverlaps,
    resolveAiSegmentVideoId,
  } = require(output);
  let pass = 0;
  const ok = (name, condition) => {
    assert.ok(condition, name);
    pass += 1;
    console.log('  ok  ', name);
  };
  const candidate = (id, start_ms, end_ms, hand = 'R') => ({
    id, start_ms, end_ms, hand, type: '移物', desc: `${id} 作业`,
  });

  const payload = buildAiSegmentElementPayload([
    candidate('c1', 1200, 2400),
    candidate('c2', 2600, 3500, 'L'),
  ], { 移物: 'VA' });
  ok('写入 payload 保留候选原始 start_ms', payload.map((row) => row.start_ms).join(',') === '1200,2600');
  ok('写入 payload 保留手别、顺序及 AI 来源', payload[0].seq === 1 && payload[0].hand === 'R' && payload[0].source === 'ai_assisted');
  ok('写入 payload 时长按服务端两位小数口径', payload[0].dur_s === 1.2 && payload[1].dur_s === 0.9);
  ok('双手并行不构成同手重叠', findSameHandOverlaps([candidate('r', 0, 2000, 'R'), candidate('l', 500, 2500, 'L')]).length === 0);
  const overlap = findSameHandOverlaps([candidate('r1', 0, 3200), candidate('r2', 3000, 5000)]);
  ok('同手重叠按 V2 阻断且报告重叠区间', overlap.length === 1 && overlap[0].overlapMs === 200 && overlap[0].previousId === 'r1');
  ok('按落库两位小数时长识别 5ms 重叠', findSameHandOverlaps([candidate('r1', 0, 1005), candidate('r2', 1005, 2000)]).some((item) => item.overlapMs === 5));
  ok('零上传本地视频不伪造 video_id', resolveAiSegmentVideoId('local', null) === null);
  ok('服务器视频关联真实文件名', resolveAiSegmentVideoId('server', 'asset-123.mp4') === 'asset-123.mp4');

  console.log(`\n结果: ${pass} 通过 / 0 失败`);
} finally {
  delete require.cache[require.resolve(output)];
  require('fs').unlinkSync(output);
}
