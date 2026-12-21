#!/usr/bin/env node
/**
 * 线平衡 AI Harness 评测门（F 批）。
 *
 * 纪律（沿用 run-eval-gate.cjs）：
 *  - 真值必须是人工发布过的两版方案；禁止用 AI 候选反向生成；
 *  - `status: demo` 或 labeler 为 demo/synthetic/fixture/占位时，只跑分做结构自检，
 *    门禁判 SKIPPED（退出码 78），**不得**把 demo 分数当成生产基线；
 *  - 换成真实脱敏夹具并把 status 改为 verified、labeler 填实际标注人后，才允许 --enforce。
 *
 * 用法：
 *   node scripts/gates/run-line-balance-eval-gate.cjs [fixtures.json] [--enforce]
 *
 * 退出码：0 已留档；1 评测失败/--enforce 未达标；78 SKIPPED（夹具未人工标注）。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const TOOL = path.join(ROOT, 'scripts', 'eval', 'eval-line-balance.cjs');
const DEFAULT_FIXTURE = path.join(ROOT, 'deliverables', 'line-balance', 'eval', 'fixtures.json');
const REPORT_DIR = path.join(ROOT, 'deliverables', 'gates', 'line-balance-eval');
const SKIP_EXIT = 78;
const PLACEHOLDER_LABELERS = new Set(['', '填写标注人姓名', '待填写', 'TBD', 'placeholder', 'demo', 'demo-fixture']);

function fileTimestamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function fail(message) {
  console.error('EVAL_FAIL=1');
  console.error(`EVAL_REASON=${message}`);
  console.error(message);
  return 1;
}

function skip(message) {
  console.log('EVAL_SKIP=1');
  console.log(`EVAL_REASON=${message}`);
  console.log(`SKIPPED: ${message}`);
  console.log('替换指引：把 deliverables/line-balance/eval/fixtures.json 换成人工资布过的两版方案（脱敏），');
  console.log('          status 改为 verified、labeler 填实际标注人；禁止用 AI 候选反向生成真值。');
  return SKIP_EXIT;
}

function inspectFixture(fixturePath) {
  let fixture;
  try {
    fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
  } catch (error) {
    return { error: `夹具 JSON 无法解析：${error.message}` };
  }
  if (!Array.isArray(fixture.cases) || fixture.cases.length === 0) {
    return { error: '夹具 cases 为空' };
  }
  const badCase = fixture.cases.find((row) => (
    !Array.isArray(row.stations) || row.stations.length === 0
    || !Array.isArray(row.baseline_items) || row.baseline_items.length === 0
    || !Array.isArray(row.ground_truth_items) || row.ground_truth_items.length === 0
  ));
  if (badCase) return { error: `用例 ${badCase.case_id ?? '(未命名)'} 缺少 stations/baseline_items/ground_truth_items` };

  const pseudo = fixture.cases
    .map((row) => String(row.labeler ?? '').trim())
    .filter((label) => PLACEHOLDER_LABELERS.has(label) || /^(demo|synthetic|fixture|selftest|self-test)/i.test(label));
  const status = String(fixture.status ?? '').trim();
  const verified = status === 'verified' && pseudo.length === 0;
  return {
    fixture,
    status: status || 'unknown',
    verified,
    reason: verified
      ? null
      : `夹具尚未由人工标注（status=${status || 'unknown'}，labeler=${[...new Set(pseudo)].join('/') || 'n/a'}）`,
  };
}

function main() {
  const positional = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
  const enforce = process.argv.includes('--enforce');
  const fixturePath = path.resolve(positional[0] ?? DEFAULT_FIXTURE);
  if (!fs.existsSync(fixturePath)) return skip(`未配置评测夹具（缺: ${path.relative(ROOT, fixturePath)}）`);

  const inspected = inspectFixture(fixturePath);
  if (inspected.error) return fail(inspected.error);

  fs.mkdirSync(REPORT_DIR, { recursive: true });
  const outJson = path.join(REPORT_DIR, `line-balance-${fileTimestamp()}.json`);
  console.log(`[eval] 夹具: ${path.relative(ROOT, fixturePath)}（status=${inspected.status}）`);
  console.log(`[eval] 输出: ${path.relative(ROOT, outJson)}`);

  // demo 夹具照常跑分，但不把 --enforce 传下去（避免把结构自检当生产门禁）
  const toolArgs = [TOOL, fixturePath, '--json', outJson];
  if (enforce && inspected.verified) toolArgs.push('--enforce');
  const run = spawnSync(process.execPath, toolArgs, {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 180000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, NO_COLOR: '1' },
    shell: false,
  });
  const output = `${run.stdout ?? ''}${run.stderr ?? ''}`;
  if (output) process.stdout.write(output.endsWith('\n') ? output : `${output}\n`);
  if (run.error) return fail(`评测脚本执行失败：${run.error.message ?? run.error}`);
  if (run.status !== 0) return fail(`评测脚本退出码 ${run.status}${enforce && inspected.verified ? '（--enforce 未达标）' : ''}`);
  if (!fs.existsSync(outJson)) return fail('评测脚本未生成结构化报告');

  if (!inspected.verified) {
    console.log(`EVAL_REPORT=${path.relative(ROOT, outJson).replace(/\\/g, '/')}`);
    return skip(inspected.reason);
  }

  const latest = path.join(REPORT_DIR, 'latest.json');
  try { fs.copyFileSync(outJson, latest); } catch (error) { console.warn(`latest.json 复制失败：${error.message}`); }
  console.log(`EVAL_REPORT=${path.relative(ROOT, outJson).replace(/\\/g, '/')}`);
  console.log('EVAL_BASELINE=RECORDED');
  return 0;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(`EVAL_FAIL=1\nEVAL_REASON=${error.message ?? error}`);
  process.exitCode = 1;
}
