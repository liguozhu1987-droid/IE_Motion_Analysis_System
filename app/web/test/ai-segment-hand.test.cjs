const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const esbuild = require('esbuild');

const handednessOutput = path.join(os.tmpdir(), `ie-hand-label-${process.pid}.cjs`);
const classificationOutput = path.join(os.tmpdir(), `ie-hand-classification-${process.pid}.cjs`);

function build(entry, output) {
  esbuild.buildSync({
    entryPoints: [path.join(__dirname, entry)],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: output,
    logLevel: 'silent',
  });
}

function candidate(id, start_ms, end_ms, type = '其他') {
  return {
    id,
    start_ms,
    end_ms,
    hand: 'L',
    conf: 0.8,
    tier: 'mid',
    type,
    status: 'pending',
    checked: true,
  };
}

try {
  build('../src/ai-segment/handedness.ts', handednessOutput);
  build('../src/ai-segment/hand-classification.ts', classificationOutput);
  const { FLIP_HANDEDNESS, mapHandednessLabel } = require(handednessOutput);
  const { reuseMotionTypesForHandCandidates } = require(classificationOutput);
  let pass = 0;
  const ok = (name, condition) => {
    assert.ok(condition, name);
    pass += 1;
    console.log('  ok  ', name);
  };
  const equal = (name, actual, expected) => {
    assert.strictEqual(actual, expected, name);
    pass += 1;
    console.log('  ok  ', name);
  };

  equal('普通工位画面默认翻转 MediaPipe Left', mapHandednessLabel('Left'), 'R');
  equal('普通工位画面默认翻转 MediaPipe Right', mapHandednessLabel('Right'), 'L');
  equal('镜像画面可关闭翻转', mapHandednessLabel(' Left ', false), 'L');
  equal('未知标签不会被伪装成某一侧', mapHandednessLabel('unknown'), null);
  equal('handedness 翻转默认值显式开启', FLIP_HANDEDNESS, true);

  const handCandidate = candidate('h1', 1000, 2000);
  const matched = reuseMotionTypesForHandCandidates([handCandidate], [
    candidate('m1', 1000, 1490, '拿取'),
    candidate('m2', 1490, 2000, '装配'),
  ]);
  equal('选择覆盖比例最大的帧差分类', matched.candidates[0].type, '装配');
  equal('只统计达到半段覆盖的匹配', matched.matchedCount, 1);

  const boundaryMatch = reuseMotionTypesForHandCandidates([handCandidate], [
    candidate('m1', 1000, 1500, '移物'),
  ]);
  equal('恰好覆盖一半时接受分类', boundaryMatch.candidates[0].type, '移物');

  const weakMatch = reuseMotionTypesForHandCandidates([handCandidate], [
    candidate('m1', 1000, 1499, '移物'),
  ]);
  equal('覆盖不足一半时保留“其他”', weakMatch.candidates[0].type, '其他');
  ok('未匹配原因明确呈现', weakMatch.candidates[0].reason.includes('未匹配到'));

  const ambiguous = reuseMotionTypesForHandCandidates([handCandidate], [
    candidate('m1', 1000, 1500, '移物'),
    candidate('m2', 1500, 2000, '装配'),
  ]);
  equal('同覆盖比例但类型冲突时不强行分类', ambiguous.candidates[0].type, '其他');

  console.log(`\n结果: ${pass} 通过 / 0 失败`);
} finally {
  for (const output of [handednessOutput, classificationOutput]) {
    if (fs.existsSync(output)) {
      delete require.cache[require.resolve(output)];
      fs.unlinkSync(output);
    }
  }
}
