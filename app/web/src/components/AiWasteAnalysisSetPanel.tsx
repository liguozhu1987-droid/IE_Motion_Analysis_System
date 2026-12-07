import { useEffect, useRef, useState } from 'react';
import {
  api,
  type AiWasteAnalysisCandidate,
  type AiWasteAnalysisFinalItem,
  type AiWasteAnalysisSet,
  type AiWasteAnalysisSetDetails,
  type AiWasteElementSource,
  type AiWasteFinding,
  type AiWasteIssue,
} from '../api';
import SelectMenu from './SelectMenu';

const FIVE_W_FIELDS = [
  ['what', 'What · 问题是什么'],
  ['why', 'Why · 为什么发生'],
  ['where', 'Where · 在哪里发生'],
  ['when', 'When · 何时发生'],
  ['who', 'Who · 涉及谁/什么'],
  ['how', 'How · 如何发生'],
  ['how_much', 'How much · 影响多少'],
] as const;

function candidateLabel(candidate: AiWasteAnalysisCandidate | AiWasteAnalysisFinalItem): string {
  if (!candidate.data) return '候选项';
  return 'problem' in candidate.data ? candidate.data.problem : candidate.data.evidence;
}

function candidateNeedsReview(candidate: AiWasteAnalysisCandidate): boolean {
  if (candidate.source_type !== 'issue') return false;
  const issue = candidate.data as AiWasteIssue;
  return issue.five_w?.assessment_status === 'needs_confirmation' && issue.status === '待处理';
}

function candidateDetails(candidate: AiWasteAnalysisCandidate | AiWasteAnalysisFinalItem) {
  if (!candidate.data) return null;
  if ('problem' in candidate.data) {
    const issue = candidate.data as AiWasteIssue;
    const fiveW = issue.five_w;
    return (
      <>
        {fiveW && (
          <details className="aw-analysis-fivew">
            <summary>查看 5W2H</summary>
            <dl className="aw-analysis-fivew-list">
              {FIVE_W_FIELDS.map(([key, label]) => (
                <div key={key}>
                  <dt>{label}</dt>
                  <dd>{fiveW[key]?.trim() || '待补充'}</dd>
                </div>
              ))}
            </dl>
            {fiveW.assessment_status && (
              <div><b>审核状态：</b>{fiveW.assessment_status === 'needs_confirmation' ? '待现场确认' : '证据支持'}</div>
            )}
            {fiveW.evidence && <div><b>证据锚点：</b>{fiveW.evidence}</div>}
            {fiveW.improvement_dimensions && (
              <div className="aw-analysis-fivew-economy">
                <b>改善维度：</b>
                {[
                  ['作业场所', fiveW.improvement_dimensions.workplace],
                  ['人体动作', fiveW.improvement_dimensions.body],
                  ['工具设备', fiveW.improvement_dimensions.tools],
                ].filter(([, value]) => value).map(([label, value]) => (
                  <span key={label}>{label}：{value}</span>
                ))}
              </div>
            )}
            {fiveW.action_economy && (
              <div className="aw-analysis-fivew-economy">
                <b>动作经济：</b>
                {[
                  ['数量', fiveW.action_economy.quantity],
                  ['距离', fiveW.action_economy.distance],
                  ['省力', fiveW.action_economy.ease],
                  ['双手', fiveW.action_economy.both_hands],
                ].filter(([, value]) => value).map(([label, value]) => (
                  <span key={label}>{label}：{value}</span>
                ))}
              </div>
            )}
            {fiveW.feasibility && (
              <div><b>可行性：</b>{fiveW.feasibility}{fiveW.feasibility_basis ? ` · ${fiveW.feasibility_basis}` : ''}</div>
            )}
          </details>
        )}
      </>
    );
  }
  const finding = candidate.data as AiWasteFinding;
  return (
    <details className="aw-analysis-fivew">
      <summary>查看识别依据</summary>
      <div><b>关联证据：</b>{finding.evidence}</div>
    </details>
  );
}

function stateLabel(status: AiWasteAnalysisCandidate['decision']) {
  if (status === 'included') return '已纳入';
  if (status === 'excluded') return '已排除';
  if (status === 'merged') return '已归并';
  return '待处理';
}

export default function AiWasteAnalysisSetPanel({
  stationId,
  source,
  refreshKey,
  writable,
}: {
  stationId: string;
  source: AiWasteElementSource;
  refreshKey: number;
  writable: boolean;
}) {
  const [sets, setSets] = useState<AiWasteAnalysisSet[]>([]);
  const [currentVersion, setCurrentVersion] = useState<number | null>(null);
  const [selectedSetId, setSelectedSetId] = useState<string | null>(null);
  const [details, setDetails] = useState<AiWasteAnalysisSetDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [mergeTargets, setMergeTargets] = useState<Record<string, string>>({});
  const [listView, setListView] = useState<'candidates' | 'included'>('candidates');
  const selectedRef = useRef<string | null>(null);

  const loadDetails = async (setId: string) => {
    const result = await api.aiWaste.analysisSetDetails(stationId, setId);
    selectedRef.current = setId;
    setSelectedSetId(setId);
    setDetails(result);
  };

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    api.aiWaste.analysisSets(stationId, source).then(async (result) => {
      if (!active) return;
      setSets(result.sets);
      setCurrentVersion(result.current_version);
      const preferred = result.sets.find((set) => set.set_id === selectedRef.current)
        ?? result.sets.find((set) => set.status === 'open' && set.version === result.current_version)
        ?? result.sets[0];
      if (!preferred) {
        selectedRef.current = null;
        setSelectedSetId(null);
        setDetails(null);
        return;
      }
      const detail = await api.aiWaste.analysisSetDetails(stationId, preferred.set_id);
      if (!active) return;
      selectedRef.current = preferred.set_id;
      setSelectedSetId(preferred.set_id);
      setDetails(detail);
    }).catch((err) => {
      if (active) setError((err as Error).message);
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [stationId, source, refreshKey]);

  const createSet = async () => {
    setBusyKey('create');
    setError(null);
    setMessage(null);
    try {
      const result = await api.aiWaste.createAnalysisSet(stationId, source);
      selectedRef.current = result.set_id;
      setSelectedSetId(result.set_id);
      const [list, detail] = await Promise.all([
        api.aiWaste.analysisSets(stationId, source),
        api.aiWaste.analysisSetDetails(stationId, result.set_id),
      ]);
      setSets(list.sets);
      setCurrentVersion(list.current_version);
      setDetails(detail);
      setMessage('已创建累计清单；候选来自当前任务、工位、来源线和版本的已完成批次。');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyKey(null);
    }
  };

  const chooseSet = async (setId: string) => {
    if (!setId) return;
    setBusyKey('load');
    setError(null);
    try {
      await loadDetails(setId);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyKey(null);
    }
  };

  const decide = async (
    candidate: AiWasteAnalysisCandidate,
    action: 'include' | 'exclude' | 'merge',
    canonicalItemId?: string,
  ) => {
    if (!details) return;
    const key = `${candidate.source_type}:${candidate.source_id}`;
    setBusyKey(key);
    setError(null);
    setMessage(null);
    try {
      const updated = await api.aiWaste.decideAnalysisSetItem(stationId, details.set.set_id, {
        action,
        source_type: candidate.source_type,
        source_id: candidate.source_id,
        ...(canonicalItemId ? { canonical_item_id: canonicalItemId } : {}),
      });
      setDetails(updated);
      setMessage(action === 'include'       ? '已加入累计清单。'
        : action === 'exclude' ? '已排除该候选；原始批次仍保留。'
          : '已将候选归并到选定清单项，来源溯源仍保留。');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyKey(null);
    }
  };

  const finalize = async () => {
    if (!details || !window.confirm('定稿后累计清单将只读。确认冻结当前已纳入的问题及来源记录？')) return;
    setBusyKey('finalize');
    setError(null);
    setMessage(null);
    try {
      const updated = await api.aiWaste.finalizeAnalysisSet(stationId, details.set.set_id);
      setDetails(updated);
      setSets((current) => current.map((set) => set.set_id === updated.set.set_id ? updated.set : set));
      setMessage('累计清单已定稿；原始批次与候选来源记录均保留。');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyKey(null);
    }
  };

  const activeSet = details?.set ?? null;
  const stale = Boolean(activeSet && currentVersion !== null && activeSet.version !== currentVersion);
  const canEdit = Boolean(writable && activeSet?.status === 'open' && !stale);
  const currentOpenExists = sets.some((set) => set.status === 'open' && set.version === currentVersion);
  const includedItems = details?.final_items ?? [];
  const pendingCount = details?.candidates.filter((candidate) => candidate.decision === 'pending').length ?? 0;
  const candidateItems = details?.candidates.filter((candidate) => candidate.decision !== 'included') ?? [];

  return (
    <section className="card aw-section aw-analysis-set">
      <div className="aw-analysis-head">
        <div>
          <h3>累计问题清单</h3>
          <div className="muted">把多次识别中有价值的问题整理到同一份工位清单；原始批次保留。</div>
        </div>
        <div className="aw-analysis-toolbar">
          {sets.length > 0 && (
            <label className="aw-analysis-select">
              <span className="muted">清单版本</span>
              <SelectMenu
                ariaLabel="清单版本"
                value={selectedSetId ?? ''}
                onChange={(value) => void chooseSet(value)}
                options={sets.map((set) => ({
                  value: set.set_id,
                  label: `${set.status === 'open' ? '进行中' : '已定稿'} · v${set.version} · ${new Date(set.created_at).toLocaleString()}`,
                }))}
                disabled={busyKey !== null}
                triggerStyle={{ width: '100%' }}
              />
            </label>
          )}
          {writable && !currentOpenExists && (
            <button type="button" className="btn sm" onClick={() => void createSet()} disabled={busyKey !== null}>
              {busyKey === 'create' ? '创建中…' : '从历史批次创建新清单'}
            </button>
          )}
          {activeSet && (
            <span className={`tag ${activeSet.status === 'finalized' ? 't-teal' : 't-amber'}`}>
              {activeSet.status === 'finalized' ? '已定稿' : '待整理'}
            </span>
          )}
        </div>
      </div>

      {loading && <div className="muted">正在读取分析集…</div>}
      {error && <div className="error-banner" role="alert">{error}</div>}
      {message && <div className="success-banner" role="status">{message}</div>}
      {stale && <div className="aw-analysis-note">当前任务已切换到版本 v{currentVersion}；本清单对应 v{activeSet?.version}，可查看但不可编辑，请基于当前版本新建清单。</div>}
      {!writable && activeSet?.status === 'open' && <div className="aw-analysis-note">当前用户只有读取权限，不能整理或定稿清单。</div>}
      {activeSet?.status === 'finalized' && (
        <div className="aw-analysis-note">
          清单已定稿并冻结，不能原地加入或移出条目；如需修订，请创建新清单，原定稿记录会保留。
        </div>
      )}
      {!loading && !activeSet && (
        <div className="aw-analysis-empty">
          {sets.length === 0
            ? '还没有累计清单。完成一次识别后会自动建立，也可从历史批次创建。'
            : '尚无当前版本的进行中分析集。可从当前版本的历史批次创建新清单。'}
        </div>
      )}

      {details && (
        <>
          <div className="aw-analysis-summary">
            <span>{activeSet?.title || '当前累计清单'}</span>
            <span>版本 v{activeSet?.version}</span>
            <span>识别批次 {details.batches.length}</span>
            <span>待处理 {pendingCount}</span>
            <span>已纳入 {includedItems.length}</span>
            {activeSet?.finalized_at && <span>定稿于 {new Date(activeSet.finalized_at).toLocaleString()}</span>}
          </div>

          <div className="aw-analysis-tabs" role="group" aria-label="累计清单内容">
            <button type="button" aria-pressed={listView === 'candidates'}
              id="aw-analysis-tab-candidates" aria-controls="aw-analysis-candidates"
              onClick={() => setListView('candidates')}>
              候选池 <span>{candidateItems.length}</span>
            </button>
            <button type="button" aria-pressed={listView === 'included'}
              id="aw-analysis-tab-included" aria-controls="aw-analysis-included"
              onClick={() => setListView('included')}>
              已纳入 <span>{includedItems.length}</span>
            </button>
          </div>

          <div id="aw-analysis-included" className="aw-analysis-final"
            hidden={listView !== 'included'}>
            <div className="aw-analysis-section-head">
              <b>已纳入累计清单（{includedItems.length}）</b>
              {canEdit && <button type="button" className="btn primary sm" onClick={() => void finalize()} disabled={busyKey !== null}>
                {busyKey === 'finalize' ? '定稿中…' : '定稿并冻结清单'}
              </button>}
            </div>
            {includedItems.length === 0
              ? <div className="muted">还没有纳入项；请在“候选池”中逐条确认。被排除的候选仍可重新纳入。</div>
              : <ol className="aw-analysis-list">
                {includedItems.map((item) => {
                const sourceCandidate = details.candidates.find((candidate) =>
                  candidate.source_type === item.source_type && candidate.source_id === item.source_id);
                return (
                  <li className="aw-analysis-list-item" key={item.item_id}>
                    <div className="aw-analysis-list-content">
                      <div className="aw-analysis-item-copy">
                        <span className="tag t-teal">{item.source_type === 'finding' ? '浪费点' : '问题'}</span>
                        <b>{item.data && 'waste_type' in item.data ? item.data.waste_type : '候选项'}</b>
                        <span>{candidateLabel(item)}</span>
                      </div>
                      <div className="aw-analysis-detail">{candidateDetails(item)}</div>
                      <details className="aw-analysis-provenance">
                        <summary>查看来源</summary>
                        来源批次 <code>{item.batch_id.slice(0, 8)}</code>
                        {item.source_count > 1 && <span> · 含 {item.source_count} 个来源（{item.source_count - 1} 个归并候选）</span>}
                        <span> · 原始记录 <code>{item.source_id.slice(0, 8)}</code></span>
                      </details>
                      {item.merged_sources.length > 0 && (
                        <details className="aw-analysis-provenance">
                          <summary>查看归并来源</summary>
                          {item.merged_sources.map((ref) => (
                            <div key={`${ref.source_type}:${ref.source_id}`}>
                              {ref.source_type === 'finding' ? '浪费点' : '问题'} · 批次 {ref.batch_id.slice(0, 8)} · 记录 {ref.source_id.slice(0, 8)}
                            </div>
                          ))}
                        </details>
                      )}
                      {canEdit && item.source_count > 1 && (
                        <div className="aw-analysis-provenance">如需拆分，请在候选池取消归并。</div>
                      )}
                    </div>
                    {canEdit && item.source_count === 1 && sourceCandidate && (
                      <div className="aw-analysis-list-controls">
                        <button type="button" className="btn sm ghost" disabled={busyKey !== null}
                          onClick={() => void decide(sourceCandidate, 'exclude')}>移出清单</button>
                      </div>
                    )}
                  </li>
                );
                })}
              </ol>}
          </div>

          <div id="aw-analysis-candidates"
            hidden={listView !== 'candidates'}>
          <div className="aw-analysis-section-head aw-analysis-candidate-head">
              <b>待整理候选（{candidateItems.length}）</b>
              <span className="muted">确认问题后加入；只有根因与改善方向一致时才归并。</span>
          </div>
          {candidateItems.length === 0
              ? <div className="aw-analysis-empty">没有待整理候选。</div>
            : <ol className="aw-analysis-list aw-analysis-candidates">
                {candidateItems.map((candidate) => {
                const key = `${candidate.source_type}:${candidate.source_id}`;
                const data = candidate.data;
                const targets = includedItems.filter((item) =>
                  item.source_type === candidate.source_type && item.item_id !== candidate.analysis_item_id);
                const needsReview = candidateNeedsReview(candidate);
                return (
                  <li className={`aw-analysis-list-item aw-analysis-candidate${candidate.decision !== 'pending' ? ' decided' : ''}`} key={key}>
                    <div className="aw-analysis-list-content">
                      <div className="aw-analysis-candidate-top">
                        <div className="aw-analysis-item-copy">
                          <span className={`tag ${candidate.source_type === 'issue' ? 't-amber' : 't-blue'}`}>
                            {candidate.source_type === 'finding' ? '浪费点' : '问题'}
                          </span>
                          <b>{'waste_type' in data ? data.waste_type : '未分类'}</b>
                          <span>{candidateLabel(candidate)}</span>
                          {needsReview && <span className="tag t-amber" title="请先在问题清单完成现场复核">待人工复核</span>}
                        </div>
                      </div>
                      <div className="aw-analysis-detail">{candidateDetails(candidate)}</div>
                      <details className="aw-analysis-provenance">
                        <summary>查看来源</summary>
                        批次 <code>{candidate.batch_id.slice(0, 8)}</code>
                        {' · '}{candidate.batch_created_at ? new Date(candidate.batch_created_at).toLocaleString() : '时间未知'}
                        {' · '}{candidate.model ?? '模型未知'}
                        {candidate.prompt_version ? ` · ${candidate.prompt_version}` : ''}
                      </details>
                      {candidate.decision_note && <div className="aw-analysis-note">处理说明：{candidate.decision_note}</div>}
                    </div>
                    <div className="aw-analysis-list-controls">
                      <span className={`tag ${candidate.decision === 'included' ? 't-teal' : candidate.decision === 'pending' ? 't-gray' : 't-amber'}`}>
                        {stateLabel(candidate.decision)}
                      </span>
                      {canEdit && (
                        <div className="aw-analysis-actions">
                        {candidate.decision === 'merged' ? (
                          <button type="button" className="btn sm" disabled={busyKey !== null || needsReview}
                            title={needsReview ? '请先在问题清单完成人工复核' : '取消归并，并作为独立条目保留'}
                            onClick={() => void decide(candidate, 'include')}>拆分为独立项</button>
                        ) : (
                          <button type="button" className="btn sm primary" disabled={busyKey !== null || needsReview}
                            title={needsReview ? '请先在问题清单完成人工复核' : undefined}
                            onClick={() => void decide(candidate, 'include')}>
                            {candidate.decision === 'excluded' ? '重新纳入' : '加入清单'}
                          </button>
                        )}
                        {candidate.decision !== 'excluded' && (
                          <details className="aw-candidate-more">
                            <summary>更多操作</summary>
                            {candidate.decision === 'pending' && (
                              <button type="button" className="btn sm ghost" disabled={busyKey !== null}
                                onClick={() => void decide(candidate, 'exclude')}>暂不纳入</button>
                            )}
                            {candidate.decision === 'merged' && (
                              <button type="button" className="btn sm ghost" disabled={busyKey !== null}
                                onClick={() => void decide(candidate, 'exclude')}>取消归并并移出</button>
                            )}
                            {targets.length > 0 && (
                              <div className="aw-analysis-merge-controls">
                                <SelectMenu
                                  ariaLabel="选择归并目标"
                                  value={mergeTargets[key] ?? ''}
                                  onChange={(value) => setMergeTargets((current) => ({ ...current, [key]: value }))}
                                  options={[
                                    { value: '', label: '选择归并目标' },
                                    ...targets.map((target) => ({
                                      value: target.item_id,
                                      label: `${target.data && 'waste_type' in target.data ? target.data.waste_type : '候选项'} · ${candidateLabel(target).slice(0, 42)}`,
                                    })),
                                  ]}
                                  triggerClassName="aw-analysis-merge-select"
                                />
                                <button type="button" className="btn sm" disabled={busyKey !== null || needsReview || !mergeTargets[key]}
                                  title={needsReview ? '请先在问题清单完成人工复核' : undefined}
                                  onClick={() => void decide(candidate, 'merge', mergeTargets[key])}>归并</button>
                              </div>
                            )}
                          </details>
                        )}
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>}
          </div>
        </>
      )}
    </section>
  );
}
