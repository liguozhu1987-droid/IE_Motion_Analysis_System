/**
 * D 批：线平衡 AI 提案评审面板。
 * 断言三件事：
 * 1) 面板能渲染提案摘要、blocking/flag/drop_op 分级违规、评分与基线对比、objective-regression 提示；
 * 2) 拒绝态不出现采纳按钮；空态只提示生成；
 * 3) 页面与 API 走已有 ai-proposals 接口，采纳后刷新版本链，丢弃只写审计。
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const scorecard = {
  total: 62.5,
  reference_total: 65,
  passed_gate: true,
  gate_codes: [],
  dimensions: {
    bottleneck: { score: 60, weight: 35, baseline_value: 20, candidate_value: 21 },
    takt: { score: 100, weight: 20, baseline_value: 80, candidate_value: 78 },
    smoothness: { score: 55, weight: 20, baseline_value: 4, candidate_value: 4.5 },
    balance: { score: 48, weight: 15, baseline_value: 82, candidate_value: 80 },
    change_cost: { score: 90, weight: 10, baseline_value: 0, candidate_value: 2 },
  },
  metrics: {
    bottleneck: { baseline: 20, candidate: 21, delta: 1 },
    smoothness: { baseline: 4, candidate: 4.5, delta: 0.5 },
    balance: { baseline: 82, candidate: 80, delta: -2 },
    takt_load_pct: { baseline: 80, candidate: 78, delta: -2 },
    changed_item_count: 2,
  },
};

const proposal = {
  proposal_id: '11111111-1111-4111-8111-111111111111',
  plan_id: 'plan-1',
  baseline_version_no: 3,
  intent: 'reduce_bottleneck',
  summary: '把 OP02 的锁付搬到 S02',
  model: null,
  prompt_version: 'LBP-PV1',
  operations: [
    { type: 'move_item', item_key: 'src:e2:work', target: { station_id: 's2', op_code: 'OP03', station_order: 1, op_order: 2 } },
    { type: 'assign_op', item_key: 'src:e2:work', op_code: 'OP03' },
  ],
  ecrs_notes: [],
  risks: [],
};

const acceptedResult = {
  accepted: true,
  applied: false,
  plan_id: null,
  source: 'provided',
  proposal_hash: 'abc123def4567890',
  violations: [
    { code: 'objective-regression', severity: 'flag', item_keys: [], message: '综合评分未优于基线参考分' },
    { code: 'route-window', severity: 'flag', item_keys: ['src:e2:work'], message: '来源窗口仅允许 S01/S02' },
    { code: 'proposal-dup-target', severity: 'drop_op', item_keys: ['src:e3:work'], message: '目标位置已被占用，已丢弃' },
  ],
  scorecard,
  proposal,
};

const rejectedResult = {
  accepted: false,
  applied: false,
  plan_id: null,
  source: 'provided',
  proposal_hash: 'feedface00000000',
  violations: [
    { code: 'proposal-ref', severity: 'blocking', item_keys: ['src:missing:work'], message: '引用了不存在的作业' },
  ],
  scorecard: { ...scorecard, total: 0, passed_gate: false, gate_codes: ['proposal-ref'] },
  proposal,
};

const noop = () => {};

async function main() {
  const { createServer } = await import('vite');
  const server = await createServer({
    configFile: path.resolve(__dirname, '..', 'vite.config.ts'),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error',
  });

  try {
    const { default: Panel } = await server.ssrLoadModule('/src/components/LineBalanceAiProposalPanel.tsx');
    const render = (props) => renderToStaticMarkup(React.createElement(Panel, {
      busy: false,
      error: null,
      disabled: false,
      onGenerate: noop,
      onAccept: noop,
      onDiscard: noop,
      onClose: noop,
      ...props,
    }));

    // 1. 可执行提案：摘要 + 违规分级 + 评分对比 + objective-regression
    const acceptedHtml = render({ result: acceptedResult });
    assert.match(acceptedHtml, /AI 提案评审/);
    assert.match(acceptedHtml, /降瓶颈/);
    assert.match(acceptedHtml, /把 OP02 的锁付搬到 S02/);
    assert.match(acceptedHtml, /操作 2 条：搬移 1 · 改派 1/);
    assert.match(acceptedHtml, /0 阻断 · 2 提示 · 1 已丢弃/);
    assert.match(acceptedHtml, /objective-regression/);
    assert.match(acceptedHtml, /未优于基线参考分/);
    assert.match(acceptedHtml, /基线参考分/);
    assert.match(acceptedHtml, /62\.50/);
    assert.match(acceptedHtml, /65\.00/);
    assert.match(acceptedHtml, /-2\.50/);
    assert.doesNotMatch(acceptedHtml, /is-blocking/, '无阻断项时不应出现阻断态样式');
    assert.match(acceptedHtml, /is-flag/);
    assert.match(acceptedHtml, /is-drop_op/);
    assert.match(acceptedHtml, /改动成本/);
    assert.match(acceptedHtml, /仍要采纳（评分低于基线）/);
    assert.match(acceptedHtml, /丢弃/);
    assert.match(acceptedHtml, /调用方传入/);
    assert.match(acceptedHtml, /#abc123def456/);

    // 2. 拒绝态：不提供采纳动作，只提示已留痕并可关闭
    const rejectedHtml = render({ result: rejectedResult });
    assert.match(rejectedHtml, /未通过校验 · 1 项阻断/);
    assert.match(rejectedHtml, /已按规则拒绝并写入审计/);
    assert.match(rejectedHtml, /关闭/);
    assert.doesNotMatch(rejectedHtml, /接受并生成新草稿/);
    assert.match(rejectedHtml, /is-blocking/);

    // 3. 空态：只提示生成，不出现评分区
    const emptyHtml = render({ result: null });
    assert.match(emptyHtml, /生成提案/);
    assert.match(emptyHtml, /生成预案后评审，采纳才落草稿/);
    assert.doesNotMatch(emptyHtml, /综合评分/);

    // 4. 未启用：把 503 文案放在面板内，并提示开关
    const errorHtml = render({ result: null, error: '线平衡 AI 提案未启用（AI_LINE_BALANCE_ENABLED=false）' });
    assert.match(errorHtml, /AI_LINE_BALANCE_ENABLED/);
    assert.match(errorHtml, /不会发起外部请求/);

    // 5. 页面 / API / 布局接线（源码级）
    const page = fs.readFileSync(path.resolve(__dirname, '..', 'src', 'pages', 'LineBalancePlanPage.tsx'), 'utf8');
    assert.match(page, /<LineBalanceAiProposalPanel/);
    assert.match(page, /api\.aiProposeLineBalancePlan/);
    assert.match(page, /apply: false/);
    assert.match(page, /apply: true/);
    assert.match(page, /discard: true/);
    assert.match(page, /proposal_hash: aiResult\.proposal_hash/);
    assert.match(page, /await refreshPlans\(result\.plan_id\)/);
    assert.match(page, /版本链查看来源/);

    const apiSource = fs.readFileSync(path.resolve(__dirname, '..', 'src', 'api.ts'), 'utf8');
    assert.match(apiSource, /ai-proposals/);
    assert.match(apiSource, /aiProposeLineBalancePlan/);

    const css = fs.readFileSync(path.resolve(__dirname, '..', 'src', 'styles', 'line-balance-plan.css'), 'utf8');
    assert.match(css, /\.lbp-ai-panel \{/, '缺少 AI 面板样式');
    assert.match(css, /\.lbp-ai-head \{[^}]*flex-wrap: wrap/, '面板头部需可换行，避免挤压主工具栏');
    assert.match(css, /\.lbp-ai-violation\.is-blocking/);
    assert.match(css, /\.lbp-ai-violation\.is-flag/);
    assert.match(css, /\.lbp-ai-violation\.is-drop_op/);
    assert.match(css, /\.lbp-ai-score-scroll \{[^}]*overflow-x: auto/, '评分表需横向滚动而非撑破页面');

    console.log('PASS line-balance-ai-panel: summary / blocking-flag-drop split / scorecard vs baseline / objective-regression / accept-discard wiring');
  } finally {
    await server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
