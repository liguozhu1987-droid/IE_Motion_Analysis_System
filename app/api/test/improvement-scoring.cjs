/**
 * 统一评分内核离线回归（阶段 1 · ScoringService 纯函数）。
 * 依赖 dist 构建产物：package script 先 npm run build。
 */
const assert = require('node:assert');
const {
  estimateSaveSeconds, estimateAnnualYuan, scoreBatch,
} = require('../dist/src/core/improvement/scoring.js');
const {
  SCORING_MODEL_VERSION, MOTION_ECONOMY_CODES, REJECT_REASON_CODES,
} = require('../dist/src/core/improvement/constants.js');
const { draftFiveW, inferMotionEconomy } = require('../dist/src/core/improvement/case-helpers.js');

let pass = 0;
let fail = 0;
function check(name, fn) {
  try {
    fn();
    pass += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    fail += 1;
    console.error(`  ✗ ${name}: ${e.message}`);
  }
}

console.log('改善闭环评分内核');

check('E 类全额', () => assert.strictEqual(estimateSaveSeconds(10, 'E', 0.5), 10));
check('C 类按 factor 折算', () => assert.strictEqual(estimateSaveSeconds(10, 'C', 0.5), 5));
check('S 类缺省 factor=0.5', () => assert.strictEqual(estimateSaveSeconds(10, 'S'), 5));
check('ST<=0 → 0', () => assert.strictEqual(estimateSaveSeconds(0, 'R', 0.8), 0));

check('批内归一化 P1/P2', () => {
  const scored = scoreBatch(
    [{ est_save_s: 10, difficulty: 1 }, { est_save_s: 5, difficulty: 1 }],
    { dailyOutput: null, rateYuanPerHour: null, realizationRate: null },
  );
  assert.deepStrictEqual(scored.map((s) => s.priority), [100, 50]);
  assert.deepStrictEqual(scored.map((s) => s.tier), ['P1', 'P2']);
  assert.strictEqual(scored[0].annual_yuan, null);
});

check('红线未确认封顶 P2', () => {
  const [s] = scoreBatch(
    [{ est_save_s: 10, difficulty: 1, needsRedlineConfirm: true }],
    { dailyOutput: null, rateYuanPerHour: null, realizationRate: null },
  );
  assert.strictEqual(s.priority, 100);
  assert.strictEqual(s.tier, 'P2');
});

check('年化收益公式', () => {
  const y = estimateAnnualYuan(10, { dailyOutput: 1000, rateYuanPerHour: 45, realizationRate: 0.7 });
  assert.strictEqual(y, 31937.5);
});

check('常量口径', () => {
  assert.strictEqual(SCORING_MODEL_VERSION, 'SCORE-V1');
  assert.strictEqual(MOTION_ECONOMY_CODES.length, 10);
  assert.strictEqual(REJECT_REASON_CODES.length, 8);
});

check('5W1H 草稿 what/why/how ≥8 字且标记 draft', () => {
  const fw = draftFiveW({
    wasteType: '持住', evidence: '右手持住壳体等待装配',
    measure: '治具代手持住（夹持/磁吸）',
    stationName: 'ST010', lineId: 'L01',
    elements: [{ seq: 1, desc: '持住壳体', hand: 'R', std_time: 2 }],
    involvedStd: 2, ct: 10,
  });
  assert.strictEqual(fw._draft, true);
  assert.ok(fw.what.length >= 8 && fw.why.length >= 8 && fw.how.length >= 8);
  assert.strictEqual(fw.who, '右手');
  assert.ok(fw.where.includes('ST010'));
});

check('动作经济原则推断', () => {
  assert.ok(inferMotionEconomy('治具代手持住（夹持/磁吸）').includes('ME7'));
  assert.ok(inferMotionEconomy('合并取放/一次取多件').includes('ME10'));
  assert.deepStrictEqual(inferMotionEconomy('重新评估'), []);
});

console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);