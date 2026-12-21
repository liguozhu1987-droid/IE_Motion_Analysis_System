import { useEffect, useState } from 'react';
import type {
  LineBalanceAiProposalResult,
  LineBalanceProposalOperation,
  LineBalanceProposalOperationType,
  LineBalanceProposalViolation,
} from '../api';

const INTENT_LABEL: Record<string, string> = {
  reduce_bottleneck: '降瓶颈',
  improve_smoothness: '提平滑',
  meet_takt: '满足节拍',
  minimal_change: '最小改动',
};

const OPERATION_LABEL: Record<LineBalanceProposalOperationType, string> = {
  move_item: '搬移',
  move_group: '整组搬移',
  reorder_station: '站内重排',
  assign_op: '改派',
  merge_items: '合并',
  split_item: '拆分',
  set_parallel: '设并行',
  unset_parallel: '取消并行',
  remove_item: '删除建议',
  add_note: '备注',
};

const DIMENSION_ORDER = ['bottleneck', 'takt', 'smoothness', 'balance', 'change_cost'] as const;

const DIMENSION_LABEL: Record<string, string> = {
  bottleneck: '瓶颈',
  takt: 'Takt 负载',
  smoothness: '平滑 SX',
  balance: '工位平衡率',
  change_cost: '改动成本',
};

function operationSummary(operations: LineBalanceProposalOperation[]): string {
  const counts = new Map<LineBalanceProposalOperationType, number>();
  for (const operation of operations) {
    counts.set(operation.type, (counts.get(operation.type) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([type, count]) => `${OPERATION_LABEL[type] ?? type} ${count}`)
    .join(' · ');
}

function dimensionValue(key: string, value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  if (key === 'bottleneck') return `${value.toFixed(2)} s`;
  if (key === 'takt' || key === 'balance') return `${value.toFixed(1)}%`;
  if (key === 'change_cost') return `${value} 项`;
  return value.toFixed(2);
}

const SEVERITY_CLASS: Record<LineBalanceProposalViolation['severity'], string> = {
  blocking: 'lbp-ai-violation is-blocking',
  flag: 'lbp-ai-violation is-flag',
  drop_op: 'lbp-ai-violation is-drop_op',
};

function splitViolations(violations: LineBalanceProposalViolation[]) {
  return {
    blocking: violations.filter((row) => row.severity === 'blocking'),
    flags: violations.filter((row) => row.severity === 'flag'),
    dropped: violations.filter((row) => row.severity === 'drop_op'),
  };
}

interface Props {
  result: LineBalanceAiProposalResult | null;
  busy: boolean;
  error: string | null;
  disabled: boolean;
  onGenerate: () => void;
  onAccept: () => void;
  onDiscard: (reason: string) => void;
  onClose: () => void;
}

/**
 * 线平衡 AI 提案评审面板（D 批）。
 * 只负责展示与交互：提案摘要、blocking/flag 分级的违规清单、评分与基线对比、接受/丢弃。
 * 生成、采纳、丢弃都走已有的 `ai-proposals` 接口，采纳后才落新草稿版本。
 */
export default function LineBalanceAiProposalPanel({
  result, busy, error, disabled, onGenerate, onAccept, onDiscard, onClose,
}: Props) {
  const [open, setOpen] = useState(Boolean(result || error));
  const [reason, setReason] = useState('');

  useEffect(() => {
    if (result || error) setOpen(true);
  }, [result, error]);

  useEffect(() => {
    setReason('');
  }, [result]);

  const proposal = result?.proposal ?? null;
  const scorecard = result?.scorecard ?? null;
  const violations = result?.violations ?? [];
  const { blocking, flags, dropped } = splitViolations(violations);
  const hasRegression = flags.some((row) => row.code === 'objective-regression');
  const scoreDelta = scorecard ? Math.round((scorecard.total - scorecard.reference_total + Number.EPSILON) * 100) / 100 : 0;
  const hint = result
    ? result.accepted
      ? `可执行 · 评分 ${scorecard ? scorecard.total.toFixed(2) : '—'} / 参考 ${scorecard ? scorecard.reference_total.toFixed(2) : '—'}`
      : `未通过校验 · ${blocking.length} 项阻断`
    : '生成预案后评审，采纳才落草稿';

  return (
    <section className={`lbp-ai-panel${open ? ' is-open' : ''}`} aria-label="AI 提案评审">
      <div className="lbp-ai-head">
        <button
          type="button"
          className="lbp-ai-toggle"
          aria-expanded={open}
          aria-controls="lbp-ai-body"
          onClick={() => setOpen((current) => !current)}
        >
          <span className="lbp-ai-title">AI 提案评审</span>
          <span className="lbp-ai-hint">{hint}</span>
        </button>
        <div className="lbp-ai-head-actions">
          {proposal && (
            <span className={`lbp-ai-badge${result?.source === 'llm' ? ' is-llm' : ''}`}>
              {result?.source === 'llm' ? 'LLM 生成' : '调用方传入'}
            </span>
          )}
          <button type="button" className="btn ghost sm" disabled={busy || disabled} onClick={onGenerate}>
            {result ? '重新生成' : '生成提案'}
          </button>
        </div>
      </div>

      {open && (
        <div className="lbp-ai-body" id="lbp-ai-body">
          {busy ? (
            <p className="lbp-ai-note" role="status">正在生成并校验提案…</p>
          ) : error ? (
            <div className="lbp-ai-error" role="alert">
              <span>{error}</span>
              {error.includes('未启用') && (
                <small>需要服务端开启 AI_LINE_BALANCE_ENABLED，并沿用现有 LLM 网关端点；开关关闭时不会发起外部请求。</small>
              )}
            </div>
          ) : !result ? (
            <p className="lbp-ai-note">
              先预览一次提案：只做校验与评分，不改动当前方案；点击「接受」后才克隆并保存为新草稿版本。
            </p>
          ) : (
            <>
              <div className="lbp-ai-summary">
                <span className="lbp-ai-intent">{INTENT_LABEL[proposal?.intent ?? ''] ?? proposal?.intent ?? '未知意图'}</span>
                <span className="lbp-ai-summary-text">{proposal?.summary?.trim() || '（提案未附摘要）'}</span>
                <span>操作 {proposal?.operations.length ?? 0} 条{proposal?.operations.length ? `：${operationSummary(proposal.operations)}` : ''}</span>
                <span>基线 v{proposal?.baseline_version_no ?? '—'}</span>
                {proposal?.model && <span>模型 {proposal.model}</span>}
                <span title="提案哈希用于审计追溯">#{result.proposal_hash.slice(0, 12)}</span>
              </div>

              {hasRegression && (
                <p className="lbp-ai-regression" role="status">
                  objective-regression：综合评分 {scorecard ? scorecard.total.toFixed(2) : '—'} 未优于基线参考分
                  {scorecard ? ` ${scorecard.reference_total.toFixed(2)}` : ''}，建议核对瓶颈与 SX 后再决定是否采纳。
                </p>
              )}

              <div className="lbp-ai-block">
                <div className="lbp-ai-block-head">
                  <strong>违规清单</strong>
                  <span>{blocking.length} 阻断 · {flags.length} 提示 · {dropped.length} 已丢弃</span>
                </div>
                {violations.length === 0 ? (
                  <p className="lbp-ai-ok">无违规：工艺路线、工时守恒、Takt 与引用校验均通过。</p>
                ) : (
                  <ul className="lbp-ai-violations">
                    {[...blocking, ...flags, ...dropped].map((row) => (
                      <li key={`${row.severity}-${row.code}-${row.item_keys.join(',')}`} className={SEVERITY_CLASS[row.severity]}>
                        <code>{row.code}</code>
                        <span>{row.severity === 'blocking' ? '阻断' : row.severity === 'flag' ? '提示' : '已丢弃'}</span>
                        <span className="lbp-ai-violation-message">{row.message}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {scorecard && (
                <div className="lbp-ai-score">
                  <div className="lbp-ai-score-head">
                    <div><span>综合评分</span><strong>{scorecard.total.toFixed(2)}</strong></div>
                    <div><span>基线参考分</span><strong>{scorecard.reference_total.toFixed(2)}</strong></div>
                    <div>
                      <span>差值</span>
                      <strong className={scoreDelta < 0 ? 'is-negative' : undefined}>
                        {scoreDelta > 0 ? '+' : ''}{scoreDelta.toFixed(2)}
                      </strong>
                    </div>
                    <div><span>硬门禁</span><strong>{scorecard.passed_gate ? '通过' : '未通过'}</strong></div>
                    <div><span>改动作业</span><strong>{scorecard.metrics.changed_item_count} 项</strong></div>
                  </div>
                  <div className="lbp-ai-score-scroll">
                    <table className="lbp-data-table lbp-ai-score-table">
                      <caption>评分维度对比（权重合计 100）</caption>
                      <thead>
                        <tr><th scope="col">维度</th><th scope="col">权重</th><th scope="col">得分</th><th scope="col">基线</th><th scope="col">候选</th></tr>
                      </thead>
                      <tbody>
                        {DIMENSION_ORDER.map((key) => {
                          const dimension = scorecard.dimensions[key];
                          if (!dimension) return null;
                          return (
                            <tr key={key}>
                              <th scope="row">{DIMENSION_LABEL[key] ?? key}</th>
                              <td>{dimension.weight}</td>
                              <td>{dimension.score.toFixed(2)}</td>
                              <td>{dimensionValue(key, dimension.baseline_value)}</td>
                              <td>{dimensionValue(key, dimension.candidate_value)}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              <div className="lbp-ai-actions">
                {result.accepted ? (
                  <>
                    <button type="button" className="btn primary sm" disabled={busy || disabled} onClick={onAccept}>
                      {hasRegression ? '仍要采纳（评分低于基线）' : '接受并生成新草稿'}
                    </button>
                    <label className="lbp-ai-discard">
                      <span>丢弃原因</span>
                      <input
                        value={reason}
                        maxLength={200}
                        placeholder="可选，写入审计"
                        onChange={(event) => setReason(event.target.value)}
                      />
                    </label>
                    <button type="button" className="btn ghost sm" disabled={busy || disabled} onClick={() => onDiscard(reason)}>
                      丢弃
                    </button>
                    {disabled && <span className="lbp-ai-note">当前方案有未保存改动或不可编辑，暂不能落草稿。</span>}
                  </>
                ) : (
                  <>
                    <span className="lbp-ai-note">已按规则拒绝并写入审计；处理阻断项后可重新生成。</span>
                    <button type="button" className="btn ghost sm" onClick={onClose}>关闭</button>
                  </>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
