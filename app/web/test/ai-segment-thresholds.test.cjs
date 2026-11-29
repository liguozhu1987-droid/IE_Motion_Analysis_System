const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const esbuild = require('esbuild');

const output = path.join(os.tmpdir(), `ie-ai-segment-thresholds-${process.pid}.cjs`);
const built = esbuild.buildSync({
  entryPoints: [path.join(__dirname, 'ai-segment-thresholds-entry.mjs')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: output,
  logLevel: 'silent',
});

try {
  const {
    DEFAULT_MOTION_CLASSIFICATION_THRESHOLDS: defaults,
    parseMotionClassificationThresholds: parse,
    classifyMotionFeature: classify,
    hasMotionAboveThreshold,
    MOTION_STANDARD_DEFAULT: defaultRule,
  } = require(output);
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

  const standardJson = JSON.parse(fs.readFileSync(
    path.join(__dirname, '../../config/rules/motion_standard.json'),
    'utf8',
  ));
  ok('规则 JSON 使用内置默认阈值', JSON.stringify(standardJson.ai_segment) === JSON.stringify(defaults));
  ok('内置规则副本使用相同阈值', JSON.stringify(defaultRule.ai_segment) === JSON.stringify(defaults));
  ok('完整的规则阈值可解析', JSON.stringify(parse(standardJson.ai_segment)) === JSON.stringify(defaults));
  equal('超范围的位移阈值必须拒绝', parse({ ...defaults, moveDisp: 1.01 }), null);
  equal('时长阈值必须为整数', parse({ ...defaults, inspectMinMs: 1500.5 }), null);
  equal('字符串数值必须拒绝', parse({ ...defaults, actMaxMs: '2500' }), null);
  equal('缺失字段必须拒绝', parse({ ...defaults, actMaxMs: undefined }), null);

  const feature = { durMs: 1000, eMean: 5, ePeak: 12, disp: 0.02, path: 0.01 };
  equal('内置阈值保持既有分类结果', classify(feature, defaults).type, '其他');
  equal('发布的位移阈值影响分类结果', classify(feature, { ...defaults, moveDisp: 0.015 }).type, '移物');
  equal('内置阈值保持目检分类结果', classify({ ...feature, durMs: 1600, eMean: 8.5, disp: 0.01 }, defaults).type, '目检');
  equal('静置能量阈值决定合并运动判定', hasMotionAboveThreshold({ eMean: 3.5, ePeak: 5 }, defaults), true);
  equal(
    '发布的静置能量阈值影响合并运动判定',
    hasMotionAboveThreshold({ eMean: 3.5, ePeak: 5 }, { ...defaults, deadSegCap: 4, stillPeak: 6 }),
    false,
  );

  console.log(`\n结果: ${pass} 通过 / 0 失败`);
} finally {
  delete require.cache[require.resolve(output)];
  fs.unlinkSync(output);
}
