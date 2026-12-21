const assert = require('node:assert/strict');
const { LineBalancePlanningService } = require('../dist/src/modules/line-balance-planning/line-balance-planning.service');
const { AuditLog } = require('../dist/src/entities/audit-log.entity');
const { DEFAULT_ROUTE_RULE } = require('../dist/src/modules/line-balance-planning/plan-constraints');
const { analyzeLineBalancePlan } = require('../dist/src/modules/line-balance-planning/planning-engine');

const stations = [
  { station_id: 's1', station_code: 'S01', station_name: '上料', seq_no: 1 },
  { station_id: 's2', station_code: 'S02', station_name: '装配', seq_no: 2 },
  { station_id: 's3', station_code: 'S03', station_name: '检测', seq_no: 3 },
];
const operators = [
  { op_id: 'op1', op_code: 'OP01', seq_no: 1, label: null },
  { op_id: 'op2', op_code: 'OP02', seq_no: 2, label: null },
  { op_id: 'op3', op_code: 'OP03', seq_no: 3, label: null },
];
const item = (overrides) => ({
  item_id: 'i-x',
  source_element_id: 'e-x',
  station_id: 's1',
  op_code: 'OP01',
  time_category: 'work',
  standard_time_s: 10,
  station_order: 1,
  op_order: 1,
  parallel_group: null,
  wait_mode: null,
  operator_required: 0,
  activity_kind: 'cycle',
  frequency_qty: 1,
  frequency_unit: 'cycle',
  description: '作业',
  ...overrides,
});
const items = [
  item({ item_id: 'i1', source_element_id: 'e1', station_id: 's1', op_code: 'OP01', standard_time_s: 12, station_order: 1, op_order: 1 }),
  item({ item_id: 'i2', source_element_id: 'e2', station_id: 's1', op_code: 'OP02', standard_time_s: 8, station_order: 2, op_order: 2 }),
  item({ item_id: 'i3', source_element_id: 'e3', station_id: 's2', op_code: 'OP03', standard_time_s: 10, station_order: 2, op_order: 3 }),
  item({ item_id: 'i4', source_element_id: 'e4', station_id: 's3', op_code: 'OP01', standard_time_s: 4, station_order: 1, op_order: 4 }),
];
const analysis = analyzeLineBalancePlan(stations, operators, items, 60);
const plan = {
  plan_id: 'plan-1',
  task_id: 'task-1',
  tenant_id: 'tenant-1',
  plan_name: '方案A',
  status: 'draft',
  version_no: 3,
  source_fingerprint: 'fp-1',
  takt_s: 60,
};
const bundle = {
  plan,
  items,
  operators,
  stations,
  dependencies: [],
  analysis,
  source_is_current: true,
};
const snapshot = {
  stations: stations.map((row) => ({ ...row, station_name_snapshot: row.station_name })),
  elements: items.map((row) => ({ element_id: row.source_element_id, station_id: row.station_id, type: 'manual' })),
  cycles: [],
  segments: [],
  fingerprint: 'fp-1',
  commonTakt: 60,
};
const user = { tenantId: 'tenant-1', userId: 'user-1', username: 'planner-1' };
const proposal = {
  proposal_id: '11111111-1111-4111-8111-111111111111',
  plan_id: 'plan-1',
  baseline_version_no: 3,
  intent: 'reduce_bottleneck',
  operations: [
    {
      type: 'move_item',
      item_key: 'src:e2:work',
      target: { station_id: 's2', op_code: 'OP03', station_order: 1, op_order: 2 },
    },
  ],
};

function buildService({ audits, cfg, llm }) {
  const dataSource = {
    getRepository(entity) {
      if (entity === AuditLog) {
        return { create: (value) => value, save: async (value) => audits.push(value) };
      }
      throw new Error(`unexpected repository ${entity && entity.name}`);
    },
  };
  const service = new LineBalancePlanningService(
    dataSource,
    { getActive: () => ({ json: { groups: [] } }) },
    cfg,
    llm,
  );
  service.assertPlanEditor = async () => ({ task_id: 'task-1', owner_user_id: 'user-1' });
  service.findPlan = async () => plan;
  service.loadSourceSnapshot = async () => snapshot;
  service.detail = async () => bundle;
  service.sourceTimeExpectations = () => [];
  service.routeRule = () => DEFAULT_ROUTE_RULE;
  service.clone = async (taskId, planId) => ({
    ...bundle,
    plan: { ...plan, plan_id: 'plan-2', version_no: 4, parent_plan_id: planId },
  });
  service.save = async (taskId, planId, dto) => ({
    ...bundle,
    plan: { ...plan, plan_id: planId, version_no: 4 },
    items: dto.items,
  });
  return service;
}

function chatStub(response, calls) {
  return {
    async chat(messages, opts) {
      calls.push({ messages, opts });
      return { text: JSON.stringify(response), tokensUsed: 42, finishReason: 'stop', responseFormatApplied: true };
    },
  };
}

(async () => {
  // 1. 传入提案 + apply：校验通过后 clone + save 落草稿，审计含 model/prompt/hash/scorecard
  {
    const audits = [];
    const service = buildService({ audits, cfg: { aiLineBalanceEnabled: false }, llm: null });
    const result = await service.handleAiProposal('task-1', 'plan-1', { proposal, apply: true }, user);
    assert.equal(result.accepted, true, JSON.stringify(result.violations));
    assert.equal(result.applied, true);
    assert.equal(result.plan_id, 'plan-2');
    assert.equal(result.source, 'provided');
    assert.equal(result.proposal.proposal_id, proposal.proposal_id);
    assert.equal(result.proposal.operations.length, 1);
    assert.ok(result.scorecard.total > 0);
    assert.match(result.proposal_hash, /^[0-9a-f]{64}$/);
    const accept = audits.find((row) => row.action === 'line_balance_plan_ai_accept');
    assert.ok(accept, '采纳应写 ai_accept 审计');
    const after = JSON.parse(accept.after_json);
    assert.equal(after.outcome, 'accepted');
    assert.equal(after.proposal_hash, result.proposal_hash);
    assert.equal(after.scorecard.total, result.scorecard.total);
    assert.ok(Object.prototype.hasOwnProperty.call(after, 'prompt_version'));
    assert.equal(JSON.parse(accept.before_json).version_no, 3);
    console.log('CASE accept', JSON.stringify({
      accepted: result.accepted,
      applied: result.applied,
      plan_id: result.plan_id,
      scorecard_total: result.scorecard.total,
      reference_total: result.scorecard.reference_total,
      bottleneck: result.scorecard.metrics.bottleneck,
      audit: {
        action: accept.action,
        model: after.model,
        prompt_version: after.prompt_version,
        proposal_hash: after.proposal_hash.slice(0, 16),
        scorecard_total: after.scorecard.total,
      },
    }, null, 2));
  }

  // 2. 传入提案 + 不 apply：只校验并写 ai_propose 审计
  {
    const audits = [];
    const service = buildService({ audits, cfg: { aiLineBalanceEnabled: false }, llm: null });
    const result = await service.handleAiProposal('task-1', 'plan-1', { proposal }, user);
    assert.equal(result.accepted, true);
    assert.equal(result.applied, false);
    assert.equal(audits.length, 1);
    assert.equal(audits[0].action, 'line_balance_plan_ai_propose');
  }

  // 3. 人工丢弃：接受过的提案原样回传 + discard，只写 ai_discard（含原因），不落草稿
  {
    const audits = [];
    const service = buildService({ audits, cfg: { aiLineBalanceEnabled: false }, llm: null });
    const preview = await service.handleAiProposal('task-1', 'plan-1', { proposal }, user);
    const result = await service.handleAiProposal(
      'task-1', 'plan-1',
      { proposal: preview.proposal, proposal_hash: preview.proposal_hash, discard: true, discard_reason: '手工评估不采纳' },
      user,
    );
    assert.equal(result.accepted, false);
    assert.equal(result.discarded, true);
    assert.equal(result.applied, false);
    const discard = audits.find((row) => row.action === 'line_balance_plan_ai_discard');
    assert.ok(discard, '丢弃应写 ai_discard 审计');
    const after = JSON.parse(discard.after_json);
    assert.equal(after.outcome, 'discarded');
    assert.equal(after.reason, '手工评估不采纳');
    assert.equal(after.proposal_hash, preview.proposal_hash);
    console.log('CASE discard', JSON.stringify({
      discarded: result.discarded,
      audit_action: discard.action,
      outcome: after.outcome,
      reason: after.reason,
    }));
  }

  // 4. 违规提案：拒绝、写 ai_discard、不落草稿
  {
    const audits = [];
    const service = buildService({ audits, cfg: { aiLineBalanceEnabled: false }, llm: null });
    const bad = {
      ...proposal,
      operations: [{
        type: 'move_item',
        item_key: 'src:missing:work',
        target: { station_id: 's2', op_code: 'OP03', station_order: 1, op_order: 1 },
      }],
    };
    const result = await service.handleAiProposal('task-1', 'plan-1', { proposal: bad, apply: true }, user);
    assert.equal(result.accepted, false);
    assert.equal(result.applied, false);
    assert.ok(result.violations.some((row) => row.code === 'proposal-ref'));
    assert.equal(audits.length, 1);
    assert.equal(audits[0].action, 'line_balance_plan_ai_discard');
    assert.equal(JSON.parse(audits[0].after_json).outcome, 'rejected');
    console.log('CASE reject', JSON.stringify({
      accepted: result.accepted,
      violations: result.violations.map((row) => row.code),
      audit_action: audits[0].action,
    }));
  }

  // 5. LLM 接线：开关开启时走 LlmGateway，strict json_schema；输出经校验后落草稿
  {
    const audits = [];
    const calls = [];
    const llm = chatStub(proposal, calls);
    const service = buildService({ audits, cfg: { aiLineBalanceEnabled: true, aiModel: 'stub-model' }, llm });
    const result = await service.handleAiProposal('task-1', 'plan-1', { apply: true }, user);
    assert.equal(result.accepted, true);
    assert.equal(calls.length, 1, '应恰好调用一次网关');
    assert.equal(calls[0].opts.responseFormat.type, 'json_schema');
    assert.equal(calls[0].opts.responseFormat.json_schema.strict, true);
    assert.equal(calls[0].opts.responseFormat.json_schema.schema.title, 'LineBalanceProposal');
    assert.equal(calls[0].opts.disableThinking, true);
    assert.ok(calls[0].messages[0].content.includes('禁止输出工时数字'));
    const accept = audits.find((row) => row.action === 'line_balance_plan_ai_accept');
    assert.equal(JSON.parse(accept.after_json).model, 'stub-model');
  }

  // 6. 开关关闭且未传入提案：直接拒绝，不发起外部请求
  {
    const audits = [];
    const calls = [];
    const llm = chatStub(proposal, calls);
    const service = buildService({ audits, cfg: { aiLineBalanceEnabled: false }, llm });
    await assert.rejects(
      () => service.handleAiProposal('task-1', 'plan-1', { apply: true }, user),
      /未启用/,
    );
    assert.equal(calls.length, 0, '开关关闭时不得调用 LLM');
    assert.equal(audits.length, 0);
  }

  console.log('PASS line-balance-ai-proposal: validate → score → draft (clone+save) / reject, audit with model/prompt/hash/scorecard, LLM gated by switch');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
