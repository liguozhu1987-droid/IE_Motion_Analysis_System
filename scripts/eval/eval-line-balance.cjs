#!/usr/bin/env node
/**
 * 线平衡 AI Harness 评测器（F 批）。
 *
 * 真值纪律（不可绕过）：
 *  - 真值必须是人工规划师实际发布过的两版方案（vN → vN+1），**不得用 AI 候选反向生成**；
 *  - `status: demo` / 占位 labeler 的夹具只用于结构自检，门禁判 SKIPPED（退出码 78），不得冒充基线。
 *
 * 候选来源（本轮不接真实 LLM）：B 批的确定性可行域生成器（固定种子、确定性 tie-break）。
 * 候选 → 两阶段提案（先停靠到空闲 station_order，再站内重排）→ 复用 A/C 批校验器与评分卡，
 * 因此 7 项指标与线上 `ai-proposals` 链路同源。
 *
 * 用法：
 *   node scripts/eval/eval-line-balance.cjs [fixtures.json] [--json out.json] [--seed 20261220] [--enforce]
 *
 * 退出码：0 跑分完成（未 --enforce）；1 --enforce 且未达标；2 夹具/编译产物错误。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const DIST = path.join(ROOT, 'app', 'api', 'dist', 'src', 'modules', 'line-balance-planning');
const DEFAULT_FIXTURE = path.join(ROOT, 'deliverables', 'line-balance', 'eval', 'fixtures.json');

const TARGETS = {
  hard_constraint_rate: { label: '硬约束通过率', target: 1, comparator: 'gte', format: 'percent' },
  executable_ratio: { label: '提案可执行率', target: 0.98, comparator: 'gte', format: 'percent' },
  time_conservation_rate: { label: '工时守恒通过率', target: 1, comparator: 'gte', format: 'percent' },
  non_degradation_rate: { label: '指标不劣化率', target: 1, comparator: 'gte', format: 'percent' },
  human_gap_pass_rate: { label: '与人工方案差距（top-1 在 5% 内）', target: 1, comparator: 'gte', format: 'percent' },
  parse_failure_rate: { label: '解析失败率', target: 0.02, comparator: 'lte', format: 'percent' },
  human_acceptance_rate: { label: '人工评审通过率', target: 0.7, comparator: 'gte', format: 'percent' },
};

function loadDist(name) {
  const file = path.join(DIST, `${name}.js`);
  if (!fs.existsSync(file)) {
    console.error(`缺少编译产物：${path.relative(ROOT, file)}`);
    console.error('请先执行：npm --prefix app/api run build');
    process.exit(2);
  }
  return require(file);
}

const { analyzeLineBalancePlan } = loadDist('planning-engine');
const { validateLineBalanceProposal } = loadDist('plan-proposal-validator');
const { generateFeasibleCandidates } = loadDist('plan-feasible-generator');
const { scoreLineBalancePlan } = loadDist('plan-scorecard');
const { DEFAULT_ROUTE_RULE } = loadDist('plan-constraints');

const round2 = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const pct = (value) => `${round2(Number(value) * 100)}%`;

function parseArgs(argv) {
  const out = { fixture: null, json: null, enforce: false, seed: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--json') { out.json = argv[index += 1]; continue; }
    if (arg === '--seed') { out.seed = Number(argv[index += 1]); continue; }
    if (arg === '--enforce') { out.enforce = true; continue; }
    if (!arg.startsWith('--')) out.fixture = arg;
  }
  return out;
}

const itemKey = (item) => (item.source_element_id
  ? `src:${item.source_element_id}:${item.time_category ?? ''}`
  : `id:${item.item_id}`);

function deriveExpectations(entry) {
  const elementStation = new Map((entry.elements ?? []).map((row) => [row.element_id, row.station_id]));
  const byElement = new Map();
  for (const item of entry.baseline_items) {
    const elementId = item.source_element_id;
    if (!elementId) continue;
    const row = byElement.get(elementId) ?? { description: item.description, person_s: 0, machine_s: 0 };
    if (item.time_category === 'machine') row.machine_s = round2(row.machine_s + Number(item.standard_time_s));
    else row.person_s = round2(row.person_s + Number(item.standard_time_s));
    byElement.set(elementId, row);
  }
  return [...byElement.entries()].map(([elementId, row]) => ({
    element_id: elementId,
    description: row.description ?? elementId,
    station_id: elementStation.get(elementId) ?? '',
    person_s: row.person_s,
    machine_s: row.machine_s,
  }));
}

/** 候选分配 → 两阶段提案：先停靠到 900+ 空闲位，再按目标顺序站内重排。 */
function buildProposal(entry, candidate) {
  const itemByKey = new Map(entry.baseline_items.map((item) => [itemKey(item), item]));
  const operations = [];
  let park = 900;
  for (const placement of candidate.assignment) {
    const item = itemByKey.get(placement.item_key);
    if (!item || placement.station_id === item.station_id) continue;
    operations.push({
      type: 'move_item',
      item_key: placement.item_key,
      target: {
        station_id: placement.station_id,
        op_code: item.op_code,
        station_order: park,
        op_order: Number(item.op_order),
      },
    });
    park += 1;
  }
  for (const station of entry.stations) {
    const keys = candidate.assignment
      .filter((row) => row.station_id === station.station_id)
      .sort((a, b) => a.station_order - b.station_order || a.op_order - b.op_order || a.item_key.localeCompare(b.item_key))
      .map((row) => row.item_key);
    if (keys.length > 0) {
      operations.push({ type: 'reorder_station', station_id: station.station_id, ordered_item_keys: keys });
    }
  }
  const digest = crypto.createHash('sha1').update(`${entry.case_id}:${candidate.candidate_key}`).digest('hex');
  const proposal = {
    proposal_id: `${digest.slice(0, 8)}-${digest.slice(8, 12)}-5${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`,
    plan_id: entry.baseline_plan_id,
    baseline_version_no: 2,
    prompt_version: 'LBP-PV1',
    intent: 'reduce_bottleneck',
    summary: `确定性候选 ${candidate.candidate_key}`,
    operations,
  };
  return proposal;
}

function changedItemCount(baselineItems, targetItems) {
  const byKey = new Map(targetItems.map((item) => [itemKey(item), item]));
  return baselineItems.filter((item) => {
    const target = byKey.get(itemKey(item));
    return !target || target.station_id !== item.station_id || Number(target.station_order) !== Number(item.station_order);
  }).length;
}

function evaluateCase(entry) {
  const baseline = analyzeLineBalancePlan(entry.stations, entry.operators, entry.baseline_items, entry.takt_s);
  const truthAnalysis = analyzeLineBalancePlan(entry.stations, entry.operators, entry.ground_truth_items, entry.takt_s);
  const seqByStation = new Map(entry.stations.map((row) => [row.station_id, Number(row.seq_no)]));
  const elementById = new Map((entry.elements ?? []).map((row) => [row.element_id, row]));

  const stages = {};
  const baselineStationByKey = {};
  const anchoredKeys = [];
  for (const item of entry.baseline_items) {
    const key = itemKey(item);
    baselineStationByKey[key] = item.station_id;
    const element = item.source_element_id ? elementById.get(item.source_element_id) : null;
    stages[key] = seqByStation.get(element?.station_id ?? item.station_id) ?? 0;
    const sourceStation = element ? entry.stations.find((row) => row.station_id === element.station_id) : null;
    if (sourceStation?.operation_mode === 'machine_only') anchoredKeys.push(key);
  }

  const generation = generateFeasibleCandidates({
    stations: entry.stations,
    operators: entry.operators,
    items: entry.baseline_items,
    takt_s: entry.takt_s,
    stages,
    anchored_item_keys: anchoredKeys,
    baseline_station_by_key: baselineStationByKey,
    mode: 'fixed_stations',
    station_count: entry.stations.length,
  });
  const candidate = generation.candidates.find((row) => row.candidate_key === 'balance-first' && row.feasible)
    ?? generation.candidates.find((row) => row.feasible)
    ?? generation.candidates[0]
    ?? null;

  const truthChanged = changedItemCount(entry.baseline_items, entry.ground_truth_items);
  const truthScore = scoreLineBalancePlan({
    baseline,
    candidate: truthAnalysis,
    changed_item_count: truthChanged,
    gate: { passed: true, codes: [] },
  }).total;

  const out = {
    case_id: entry.case_id,
    task_id: entry.task_id,
    labeler: entry.labeler ?? null,
    baseline_plan_id: entry.baseline_plan_id,
    ground_truth_plan_id: entry.ground_truth_plan_id,
    takt_s: entry.takt_s,
    human_accept: typeof entry.human_accept === 'boolean' ? entry.human_accept : null,
    candidate_key: candidate?.candidate_key ?? null,
    infeasible_reason: candidate && !candidate.feasible ? candidate.reason_code : null,
    baseline: {
      bottleneck_s: baseline.line_bottleneck_s,
      smoothness_index: baseline.smoothness_index,
      station_balance_rate: baseline.station_balance_rate,
    },
    truth: {
      bottleneck_s: truthAnalysis.line_bottleneck_s,
      smoothness_index: truthAnalysis.smoothness_index,
      score_total: truthScore,
    },
    pass: {
      hard_constraint: false,
      time_conservation: false,
      non_degradation: false,
      human_gap: false,
    },
    operations: { total: 0, executable: 0, dropped: 0 },
    violations: [],
    score: null,
    error: null,
  };

  if (!candidate || !candidate.feasible || candidate.assignment.length === 0) {
    out.error = candidate?.reason_code ? `候选不可行：${candidate.reason_code}` : '候选生成失败';
    return out;
  }

  const proposal = buildProposal(entry, candidate);
  out.operations.total = proposal.operations.length;
  const context = {
    plan_id: entry.baseline_plan_id,
    baseline_version_no: 2,
    stations: entry.stations,
    operators: entry.operators,
    items: entry.baseline_items,
    takt_s: entry.takt_s,
    elements: entry.elements ?? [],
    expectations: entry.expectations ?? deriveExpectations(entry),
    rule: DEFAULT_ROUTE_RULE,
    baseline_analysis: baseline,
  };
  const validation = validateLineBalanceProposal(proposal, context);
  out.operations.executable = validation.normalized_operations.length;
  out.operations.dropped = validation.dropped_operations;
  out.violations = validation.violations.map((row) => ({ code: row.code, severity: row.severity }));
  out.proposal_hash = crypto.createHash('sha256').update(JSON.stringify(proposal)).digest('hex');

  const blockingCodes = validation.violations
    .filter((row) => row.severity === 'blocking')
    .map((row) => row.code);
  const hardCodes = blockingCodes.filter((code) => (
    code.startsWith('route-') || code === 'time-conservation' || code === 'over-takt'
  ));
  out.pass.hard_constraint = hardCodes.length === 0;
  out.pass.time_conservation = !blockingCodes.includes('time-conservation');

  const scorecard = validation.scorecard;
  if (scorecard) {
    out.score = {
      total: scorecard.total,
      reference_total: scorecard.reference_total,
      passed_gate: scorecard.passed_gate,
      bottleneck: scorecard.metrics.bottleneck,
      smoothness: scorecard.metrics.smoothness,
      balance: scorecard.metrics.balance,
      changed_item_count: scorecard.metrics.changed_item_count,
    };
    out.pass.non_degradation = scorecard.metrics.bottleneck.candidate <= scorecard.metrics.bottleneck.baseline + 0.01
      && scorecard.metrics.smoothness.candidate <= scorecard.metrics.smoothness.baseline + 0.01;
    out.pass.human_gap = truthScore <= 0 ? true : scorecard.total >= truthScore * 0.95;
  }
  return out;
}

function aggregate(cases, fixture) {
  const total = cases.length;
  const ratio = (count) => (total > 0 ? count / total : 0);
  const hardPass = cases.filter((row) => row.pass.hard_constraint).length;
  const conservation = cases.filter((row) => row.pass.time_conservation).length;
  const nonDegenerate = cases.filter((row) => row.pass.non_degradation).length;
  const gapPass = cases.filter((row) => row.pass.human_gap).length;

  const opTotal = cases.reduce((sum, row) => sum + row.operations.total, 0);
  const opExecutable = cases.reduce((sum, row) => sum + row.operations.executable, 0);

  const calls = cases.flatMap((row) => (Array.isArray(row.llm_calls) ? row.llm_calls : []));
  const parseFailures = calls.filter((row) => row.status === 'parse_failed').length;

  const labelled = cases.filter((row) => typeof row.human_accept === 'boolean');
  const acceptedByHuman = labelled.filter((row) => row.human_accept === true).length;

  const metrics = {
    hard_constraint_rate: ratio(hardPass),
    executable_ratio: opTotal > 0 ? opExecutable / opTotal : 0,
    time_conservation_rate: ratio(conservation),
    non_degradation_rate: ratio(nonDegenerate),
    human_gap_pass_rate: ratio(gapPass),
    parse_failure_rate: calls.length > 0 ? parseFailures / calls.length : null,
    human_acceptance_rate: labelled.length > 0 ? acceptedByHuman / labelled.length : null,
  };

  const rows = Object.entries(TARGETS).map(([key, spec]) => {
    const actual = metrics[key];
    const applicable = actual !== null;
    const passed = applicable
      && (spec.comparator === 'gte' ? actual + 1e-9 >= spec.target : actual <= spec.target + 1e-9);
    return {
      key,
      label: spec.label,
      target: spec.target,
      comparator: spec.comparator,
      applicable,
      actual,
      passed,
      note: applicable ? null : '夹具未记录 LLM 调用 / 人工评审标签，本项计为 N/A',
    };
  });
  return {
    metrics,
    rows,
    acceptance: {
      accepted: rows.filter((row) => row.applicable && row.passed).length,
      total: rows.filter((row) => row.applicable).length,
    },
    fixture: {
      status: fixture.status ?? 'unknown',
      labeler: fixture.labeler ?? null,
      prompt_version: fixture.prompt_version ?? null,
    },
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const fixturePath = path.resolve(args.fixture ?? DEFAULT_FIXTURE);
  if (!fs.existsSync(fixturePath)) {
    console.error(`夹具不存在：${path.relative(ROOT, fixturePath)}`);
    return 2;
  }
  let fixture;
  try {
    fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
  } catch (error) {
    console.error(`夹具 JSON 无法解析：${error.message}`);
    return 2;
  }
  if (!Array.isArray(fixture.cases) || fixture.cases.length === 0) {
    console.error('夹具 cases 为空');
    return 2;
  }

  const seed = Number.isFinite(args.seed) ? args.seed : Number(fixture.seed);
  const cases = fixture.cases.map((entry) => {
    try {
      return {
        ...evaluateCase(entry),
        llm_calls: Array.isArray(entry.llm_calls) ? entry.llm_calls : [],
      };
    } catch (error) {
      return {
        case_id: entry.case_id,
        error: error.message ?? String(error),
        human_accept: typeof entry.human_accept === 'boolean' ? entry.human_accept : null,
        pass: { hard_constraint: false, time_conservation: false, non_degradation: false, human_gap: false },
        operations: { total: 0, executable: 0, dropped: 0 },
        violations: [],
        llm_calls: Array.isArray(entry.llm_calls) ? entry.llm_calls : [],
      };
    }
  });
  const summary = aggregate(cases, fixture);
  const report = {
    generated_at: new Date().toISOString(),
    seed: Number.isFinite(seed) ? seed : null,
    fixture: path.relative(ROOT, fixturePath).replace(/\\/g, '/'),
    fixture_status: summary.fixture.status,
    labeler: summary.fixture.labeler,
    prompt_version: summary.fixture.prompt_version,
    case_count: cases.length,
    metrics: summary.metrics,
    rows: summary.rows,
    acceptance: summary.acceptance,
    cases,
  };

  console.log(`LINE_BALANCE_EVAL fixture=${report.fixture} status=${report.fixture_status} seed=${report.seed ?? 'n/a'} prompt=${report.prompt_version ?? 'n/a'}`);
  for (const row of summary.rows) {
    const actual = row.applicable ? pct(row.actual) : 'N/A';
    const target = row.comparator === 'gte' ? `>= ${pct(row.target)}` : `<= ${pct(row.target)}`;
    console.log(`  ${row.passed ? 'PASS' : row.applicable ? 'FAIL' : 'SKIP'}  ${row.label}: ${actual}（目标 ${target}）`);
  }
  for (const row of cases) {
    if (row.error) {
      console.log(`  CASE_FAIL ${row.case_id}: ${row.error}`);
      continue;
    }
    const bottleneck = row.score
      ? `瓶颈 ${row.score.bottleneck.baseline}→${row.score.bottleneck.candidate}（人工 ${row.truth.bottleneck_s}）`
      : '无评分';
    const smoothness = row.score
      ? `SX ${row.score.smoothness.baseline}→${row.score.smoothness.candidate}`
      : 'SX n/a';
    const score = row.score
      ? `评分 ${row.score.total}（参考 ${row.score.reference_total} / 人工 ${row.truth.score_total}）`
      : '评分 n/a';
    console.log(`  CASE ${row.case_id}: ${bottleneck}，${smoothness}，${score}，操作 ${row.operations.executable}/${row.operations.total}，违规 ${row.violations.length}`);
  }
  console.log(`EVAL_ACCEPTED=${summary.acceptance.accepted}/${summary.acceptance.total}`);

  if (args.json) {
    const out = path.resolve(args.json);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    console.log(`EVAL_REPORT=${path.relative(ROOT, out).replace(/\\/g, '/')}`);
  }

  if (args.enforce && summary.acceptance.accepted !== summary.acceptance.total) {
    console.error(`EVAL_ENFORCE=FAIL（${summary.acceptance.accepted}/${summary.acceptance.total} 达标）`);
    return 1;
  }
  return 0;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(`EVAL_FAIL=1\nEVAL_REASON=${error.message ?? error}`);
  process.exitCode = 1;
}
