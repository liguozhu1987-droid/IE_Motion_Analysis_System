/**
 * 改善闭环规则黄金样本（阶段 1 · 确定性内核回归）。
 *
 * 目的：给「旧分析引擎整体保留」提供可执行基线——
 *  - VA 三级判定（检查=RNVA / 装配=VA）
 *  - 规则浪费（持住 / 搬运 / 重复取放 / 检验冗余）
 *  - ECRSA 候选（治具 / 料架 / 取消合并检验）
 * 不调用 LLM，不依赖数据库。
 *
 * 运行：npm run test:improvement-eval
 */
const fs = require('node:fs');
const path = require('node:path');
const { analyzeStation } = require('../dist/src/modules/analysis/engine.js');
const { buildCandidates } = require('../dist/src/modules/suggestions/engine.js');

const rules = (name) => JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../config/rules', name), 'utf8'));
const vaRules = rules('va_rules.json');
const wasteRules = rules('waste_triggers.json');
const ecrsa = rules('ecrsa_map.json');

let pass = 0;
let fail = 0;
function check(name, cond, detail) {
  if (cond) { pass += 1; console.log(`  OK   ${name}`); }
  else { fail += 1; console.log(`  X    ${name}${detail !== undefined ? `  -> ${JSON.stringify(detail).slice(0, 300)}` : ''}`); }
}

const station = { station_id: 'EVAL-ST01', name: '黄金样本工位', line_id: 'EVAL-L01', version: 1, tt: 10 };

function el(id, seq, type, dur, desc, hand = 'R', va = 'RNVA') {
  return {
    element_id: id, station_id: station.station_id, seq, start_ms: (seq - 1) * dur * 1000,
    dur_s: dur, std_time: Math.round(dur * 1.15 * 100) / 100,
    hand, type, desc, va_class: va, outlier_flag: 0, rating: 1, allowance: 0.15, bol_version: 1,
  };
}

function analyze(elements) {
  return analyzeStation(station, elements, vaRules, wasteRules);
}

// 1) 持住：VA=NVA、规则浪费=持住、措施=治具
{
  const elements = [el('E1', 1, '持住', 2.5, '扶住壳体等待装配', 'L', 'NVA')];
  const a = analyze(elements);
  const ca = buildCandidates(a, ecrsa, null);
  check('持住：VA 归类 NVA', a.elements[0].va_effective === 'NVA', a.elements[0]);
  check('持住：命中「持住」浪费', a.wastes.some((w) => w.waste === '持住'), a.wastes.map((w) => w.waste));
  check('持住：措施含治具', ca.some((c) => /治具/.test(c.measure)), ca.map((c) => c.measure));
  check('持住：预估节省 > 0', ca.every((c) => c.est_save_s > 0), ca.map((c) => c.est_save_s));
}

// 2) 同描述移物 ×2：搬运 + 重复取放；措施含料架/合并
{
  const elements = [el('E2', 1, '移物', 2.2, '取前壳', 'R', 'VA'), el('E3', 2, '移物', 2.2, '取前壳', 'R', 'VA')];
  const a = analyze(elements);
  const ca = buildCandidates(a, ecrsa, null);
  const types = a.wastes.map((w) => w.waste);
  check('移物：命中「搬运」', types.includes('搬运'), types);
  check('移物：命中「重复取放」', types.includes('重复取放'), types);
  check('移物：措施含料架或合并', ca.some((c) => /料架|合并/.test(c.measure)), ca.map((c) => c.measure));
}

// 3) 同描述检查 ×2：检验冗余；措施含取消/合并检验
{
  const elements = [el('E4', 1, '检查', 1.5, '目检外观', 'R', 'RNVA'), el('E5', 2, '检查', 1.5, '目检外观', 'R', 'RNVA')];
  const a = analyze(elements);
  const ca = buildCandidates(a, ecrsa, null);
  check('检查：默认 RNVA', a.elements[0].va_effective === 'RNVA', a.elements[0]);
  check('检查：命中「检验冗余」', a.wastes.some((w) => w.waste === '检验冗余'), a.wastes.map((w) => w.waste));
  check('检查：措施含取消/合并检验', ca.some((c) => /取消|合并/.test(c.measure)), ca.map((c) => c.measure));
}

// 4) 装配默认 VA
{
  const a = analyze([el('E6', 1, '装配', 2.0, '装前壳到位', 'R', 'VA')]);
  check('装配：默认 VA', a.elements[0].va_effective === 'VA', a.elements[0]);
}

console.log(`\n通过 ${pass} / 失败 ${fail}`);
process.exit(fail === 0 ? 0 : 1);