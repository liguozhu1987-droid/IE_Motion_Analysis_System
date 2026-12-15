import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  api, ApiError, type CaseElementMappingGroup, type LineScenarioOptions, type LineScenarioResult,
} from '../api';
import { taskRouteHref } from '../taskContext';
import '../styles/line-scenario-comparison.css';

interface Props {
  anchorStationId: string;
  taskId: string;
  onBack: () => void;
  backLabel?: string;
}

const seconds = (value: number) => `${Number(value || 0).toFixed(1)}s`;
const signed = (value: number, suffix = 's') => `${value > 0 ? '+' : ''}${Number(value || 0).toFixed(1)}${suffix}`;
const yuan = (value: number) =>
  `${value < 0 ? '-¥' : '¥'}${Math.abs(value).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const sourceLabel = (source: LineScenarioOptions['source_line']) =>
  source === 'ai' ? 'AI 自动分解线' : '手工分解线';
const scenarioVersionLabel = (origin: 'task' | 'original', version: number) =>
  `${origin === 'original' ? '原BOL' : '任务'} v${version}`;
const defaultScenarioVersion = (station: LineScenarioOptions['stations'][number]) =>
  station.available_versions.reduce((latest, version) => Math.max(latest, version), station.baseline_version);

function bottleneckText(summary: LineScenarioResult['before']) {
  return summary.bottlenecks.map((station) => `${station.station_code} ${seconds(station.ct_s)}`).join('、') || '—';
}

function SummaryCard({
  label,
  before,
  after,
  change,
  note,
}: {
  label: string;
  before: string;
  after: string;
  change: string;
  note?: string;
}) {
  return (
    <article className="lsc-summary-card">
      <span>{label}</span>
      <strong>{before} <span aria-hidden="true">→</span> {after}</strong>
      <b>{change}</b>
      {note && <small>{note}</small>}
    </article>
  );
}

function ScenarioChart({
  result,
  side,
  maxCt,
}: {
  result: LineScenarioResult;
  side: 'before' | 'after';
  maxCt: number;
}) {
  const isAfter = side === 'after';
  const heading = isAfter ? '改善后场景' : '改善前基线';
  const summary = result[side];
  const baselineLabel = result.rows.some((row) => row.baseline_origin === 'original')
    ? '改善前基线（含原BOL沿用）'
    : '改善前基线';
  return (
    <figure className="lsc-chart-panel" aria-describedby={`lsc-${side}-caption`}>
      <figcaption id={`lsc-${side}-caption`}>
        <strong>{!isAfter ? baselineLabel : heading}</strong>
        <span>瓶颈 {bottleneckText(summary)}</span>
      </figcaption>
      <div className="lsc-chart-plot" role="img" aria-label={`${heading}工位 CT 柱形图，纵轴 0 至 ${seconds(maxCt)}，各柱堆叠显示 VA、RNVA 和 NVA`}>
        <div className="lsc-chart-y-axis" aria-hidden="true">
          <span>{seconds(maxCt)}</span>
          <span>{seconds(maxCt / 2)}</span>
          <span>0s</span>
        </div>
        <div className="lsc-chart-columns">
        <div className="lsc-chart-scale" aria-hidden="true">
          <span className="lsc-grid-axis" />
          <span className="lsc-grid-line" style={{ bottom: '0%' }} />
          <span className="lsc-grid-line is-minor" style={{ bottom: '25%' }} />
          <span className="lsc-grid-line" style={{ bottom: '50%' }} />
          <span className="lsc-grid-line is-minor" style={{ bottom: '75%' }} />
          <span className="lsc-grid-line" style={{ bottom: '100%' }} />
          <div
            className="lsc-bottleneck-line"
            style={{ bottom: `${maxCt > 0 ? Math.max(0, Math.min(100, summary.bottleneck_ct_s / maxCt * 100)) : 0}%` }}
            title={`瓶颈 ${seconds(summary.bottleneck_ct_s)}`}
          />
        </div>
        {result.rows.map((row) => {
          const value = row[side];
          const label = `${row.station_code} ${row.station_name}`;
          const parts = [
            { key: 'va', label: 'VA', value: value.va },
            { key: 'rnva', label: 'RNVA', value: value.rnva },
            { key: 'nva', label: 'NVA', value: value.nva },
          ];
          const gap = Math.max(0, summary.bottleneck_ct_s - value.ct);
          const isBottleneck = gap < 1e-6;
          const ctPct = maxCt > 0 ? Math.max(0, Math.min(100, value.ct / maxCt * 100)) : 0;
          return (
            <div className="lsc-chart-column" key={row.station_id}>
              <div className="lsc-column-track">
                <strong
                  className={`lsc-chart-value${isBottleneck ? ' is-bottleneck' : ''}`}
                  style={{ bottom: `${ctPct}%` }}
                >
                  {seconds(value.ct)}
                </strong>
                <div
                  className={`lsc-column${isAfter && row.status === 'reused' ? ' is-reused' : ''}${gap > 0 ? ' has-gap' : ''}`}
                  style={{ height: `${maxCt > 0 ? Math.max(0, summary.bottleneck_ct_s / maxCt * 100) : 0}%` }}
                  title={`${label}，CT ${seconds(value.ct)}；VA ${seconds(value.va)}；RNVA ${seconds(value.rnva)}；NVA ${seconds(value.nva)}${gap > 0 ? `；补偿至瓶颈 ${seconds(gap)}` : ''}${isAfter && row.status === 'reused' ? `；沿用${row.baseline_origin === 'original' ? '原BOL' : '任务基线'}` : ''}`}
                >
                  <div
                    className="lsc-column-actual"
                    style={{ height: `${summary.bottleneck_ct_s > 0 ? Math.max(0, value.ct / summary.bottleneck_ct_s * 100) : 0}%` }}
                  >
                    {parts.map((part) => (
                      <span
                        className={`lsc-column-part lsc-${part.key}`}
                        key={part.key}
                        style={{ height: `${value.ct > 0 ? Math.max(0, part.value / value.ct * 100) : 0}%` }}
                        title={`${part.label} ${seconds(part.value)}`}
                      />
                    ))}
                  </div>
                  {gap > 0 && (
                    <span
                      className="lsc-column-gap"
                      style={{ height: `${summary.bottleneck_ct_s > 0 ? Math.max(0, gap / summary.bottleneck_ct_s * 100) : 0}%` }}
                      title={`补偿至瓶颈 ${seconds(gap)}`}
                    />
                  )}
                </div>
              </div>
              <span className="lsc-chart-labels">
                <span className="lsc-chart-station" title={label}>{row.station_code}</span>
                {isAfter && row.status === 'reused' && <span className="lsc-reuse-mark">{row.baseline_origin === 'original' ? '原版沿用' : '沿用'}</span>}
              </span>
            </div>
          );
        })}
        </div>
      </div>
    </figure>
  );
}

function ElementChanges({ row }: { row: LineScenarioResult['rows'][number] }) {
  const comparison = row.element_comparison;
  if (!comparison) {
    return <span className="lsc-muted">{row.baseline_origin === 'original' ? '沿用原BOL，无复测变化' : '沿用基线，无复测变化'}</span>;
  }
  const lowMatch = comparison.pairing_rate < 60;
  const cautiousMatch = comparison.pairing_rate >= 60 && comparison.pairing_rate < 80;
  return (
    <details className="lsc-element-details">
      <summary>
        要素差异 · 配对率 {comparison.pairing_rate}%
        {lowMatch ? ' · 低置信' : cautiousMatch ? ' · 谨慎归因' : ''}
      </summary>
      <p className="lsc-attribution-note">
        配对仅用于解释变化，不替代工位 CT，也不自动归因给改善措施。
      </p>
      {comparison.warnings.length > 0 && <p className="lsc-attribution-warning" role="note">{comparison.warnings.join('；')}</p>}
      <div className="lsc-element-table-wrap" role="region" aria-label={`${row.station_code} 要素差异表`} tabIndex={0}>
        <table className="lsc-element-table">
          <caption>{row.station_code} 前后要素匹配结果</caption>
          <thead>
            <tr><th scope="col">改善前</th><th scope="col">改善后</th><th scope="col">关系</th><th scope="col" className="num">ΔST</th></tr>
          </thead>
          <tbody>
            {comparison.pairs.map((pair, index) => (
              <tr key={`${pair.prev?.element_id ?? 'new'}:${pair.curr?.element_id ?? 'none'}:${index}`}>
                <td>{pair.prev ? `#${pair.prev.seq} ${pair.prev.desc}` : '—'}</td>
                <td>{pair.curr ? `#${pair.curr.seq} ${pair.curr.desc}` : '未匹配，待核对'}</td>
                <td>
                  {pair.quality === 'success' ? '匹配'
                    : pair.quality === 'partial' ? '相似候选'
                      : '未匹配'}
                  {pair.referenced ? ' · 有措施引用' : ''}
                </td>
                <td className="num">{pair.quality === 'unmatched' ? '—' : signed(pair.delta_std)}</td>
              </tr>
            ))}
            {comparison.added.map((element) => (
              <tr key={`added:${element.element_id}`}>
                <td>—</td><td>#{element.seq} {element.desc}</td>
                <td>后版新增/未配对</td><td className="num">—</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

type AttributionDraftGroup = {
  before_element_ids: string[];
  after_element_ids: string[];
  change_type: '' | CaseElementMappingGroup['change_type'];
  reason: string;
  suggested_after_id?: string;
};

type ScenarioElementChoice = { element_id: string; seq: number; desc: string };

function scenarioElementChoices(
  row: LineScenarioResult['rows'][number],
  side: 'before' | 'after',
): ScenarioElementChoice[] {
  const comparison = row.element_comparison;
  if (!comparison) return [];
  const paired = comparison.pairs.flatMap((pair) => {
    const element = side === 'before' ? pair.prev : pair.curr;
    return element ? [{ element_id: element.element_id, seq: element.seq, desc: element.desc }] : [];
  });
  const unmatched = (side === 'before' ? comparison.removed : comparison.added)
    .map((element) => ({ element_id: element.element_id, seq: element.seq, desc: element.desc }));
  return [...new Map([...paired, ...unmatched].map((element) => [element.element_id, element])).values()]
    .sort((a, b) => a.seq - b.seq);
}

function initialAttributionDraft(
  measure: LineScenarioOptions['stations'][number]['linked_measures'][number],
  row: LineScenarioResult['rows'][number],
): AttributionDraftGroup[] {
  if (measure.after_bol_version === row.after_version && measure.element_mappings?.length) {
    return measure.element_mappings.map((mapping) => ({
      ...mapping,
      change_type: mapping.change_type,
      reason: mapping.reason ?? '',
    }));
  }
  const candidates = new Map(
    (row.element_comparison?.pairs ?? [])
      .filter((pair) => pair.prev && pair.curr && measure.element_ids.includes(pair.prev.element_id))
      .map((pair) => [pair.prev!.element_id, pair.curr!.element_id]),
  );
  return measure.element_ids.map((beforeId) => ({
    before_element_ids: [beforeId],
    after_element_ids: [],
    change_type: '',
    reason: '',
    suggested_after_id: candidates.get(beforeId),
  }));
}

function CaseAttributionEditor({
  measure,
  row,
  busy,
  onSave,
  onVerify,
}: {
  measure: LineScenarioOptions['stations'][number]['linked_measures'][number];
  row: LineScenarioResult['rows'][number];
  busy: boolean;
  onSave: (caseId: string, payload: { after_bol_version: number; mappings: CaseElementMappingGroup[] }) => Promise<void>;
  onVerify: (caseId: string) => Promise<void>;
}) {
  const savedMappings = measure.after_bol_version === row.after_version ? measure.element_mappings : null;
  const [groups, setGroups] = useState<AttributionDraftGroup[]>(() => initialAttributionDraft(measure, row));
  const [formError, setFormError] = useState<string | null>(null);
  const draftKey = `${measure.case_id}:${measure.after_bol_version ?? ''}:${row.after_version}:${measure.attribution_confirmed_at ?? ''}`;
  useEffect(() => {
    setGroups(initialAttributionDraft(measure, row));
    setFormError(null);
  }, [draftKey]);

  const beforeChoices = scenarioElementChoices(row, 'before');
  const afterChoices = scenarioElementChoices(row, 'after');
  const changeLabels: Record<AttributionDraftGroup['change_type'], string> = {
    '': '选择变化类型',
    unchanged: '未变化',
    modified: '修改',
    merged: '合并',
    split: '拆分',
    removed: '消除',
    added: '新增',
    unmatched: '暂无法配对',
  };

  const updateGroup = (index: number, patch: Partial<AttributionDraftGroup>) => {
    setGroups((current) => current.map((group, groupIndex) =>
      groupIndex === index ? { ...group, ...patch } : group));
    setFormError(null);
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const invalidGroup = groups.find((group) => !group.change_type
      || (['removed', 'unmatched'].includes(group.change_type) && !group.reason.trim()));
    if (groups.length === 0 || invalidGroup) {
      setFormError('请为每组要素选择变化类型；“消除/暂无法配对”还需填写原因。');
      return;
    }
    setFormError(null);
    await onSave(measure.case_id, {
      after_bol_version: row.after_version,
      mappings: groups.map(({ before_element_ids, after_element_ids, change_type, reason }) => ({
        before_element_ids,
        after_element_ids,
        change_type: change_type as CaseElementMappingGroup['change_type'],
        reason: reason.trim() || null,
      })),
    });
  };

  return (
    <details className="lsc-attribution-editor">
      <summary>人工映射 / Case 验证</summary>
      {measure.after_bol_version !== null && (
        <p className="lsc-attribution-state">
          已关联复测版 v{measure.after_bol_version}
          {measure.after_ct !== null ? ` · Case CT ${seconds(measure.before_ct ?? 0)} → ${seconds(measure.after_ct)}` : ''}
          {measure.attribution_confirmed_by ? ` · ${measure.attribution_confirmed_by} 确认` : ''}
        </p>
      )}
      {row.status !== 'retested' ? (
        <p className="lsc-muted">本工位沿用基线，不可作为复测版验证。</p>
      ) : measure.status !== 'accepted' ? (
        <p className="lsc-muted">仅已采纳的措施可关联复测。</p>
      ) : !measure.actual_completed_at ? (
        <p className="lsc-muted">请先在改善闭环回填措施实施完成时间。</p>
      ) : measure.after_ct !== null ? (
        <p className="lsc-muted">此 Case 已完成复测验证；如需再次复测，请建立新 Case。</p>
      ) : measure.element_ids.length === 0 ? (
        <p className="lsc-muted">此 Case 没有关联改善前要素，无法人工配对。</p>
      ) : (
        <>
          {measure.verified_at && (
            <p className="lsc-attribution-state">
              已人工确认实际效果；此处仍可单独完成复测 CT 验证。
            </p>
          )}
          {measure.after_bol_version !== null && measure.after_bol_version !== row.after_version && (
            <p className="lsc-attribution-warning" role="note">
              此措施当前关联 v{measure.after_bol_version}；下方将改关联到本次场景 v{row.after_version}。
            </p>
          )}
          <p className="lsc-attribution-note">
            系统匹配仅作候选；验证按所选后版要素 ST 计算 Case after_ct，不回填措施节省。
          </p>
          <form className="lsc-attribution-form" onSubmit={(event) => void submit(event)} aria-label={`${measure.measure} 人工要素映射`}>
            {groups.map((group, index) => {
              const candidate = group.suggested_after_id
                ? afterChoices.find((element) => element.element_id === group.suggested_after_id)
                : undefined;
              const beforeId = group.before_element_ids[0];
              return (
                <fieldset className="lsc-attribution-group" key={`${measure.case_id}-${index}`}>
                  <legend>映射组 {index + 1}</legend>
                  <label>
                    改善前要素
                    <select
                      name={`before_elements_${index}`}
                      multiple
                      size={3}
                      value={group.before_element_ids}
                      onChange={(event) => updateGroup(index, {
                        before_element_ids: Array.from(event.currentTarget.selectedOptions, (option) => option.value),
                      })}
                    >
                      {beforeChoices.map((element) => (
                        <option key={element.element_id} value={element.element_id}>#{element.seq} {element.desc}</option>
                      ))}
                      {group.before_element_ids.filter((id) => !beforeChoices.some((element) => element.element_id === id)).map((id) => (
                        <option key={id} value={id}>{id}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    改善后要素
                    <select
                      name={`after_elements_${index}`}
                      multiple
                      size={3}
                      value={group.after_element_ids}
                      onChange={(event) => updateGroup(index, {
                        after_element_ids: Array.from(event.currentTarget.selectedOptions, (option) => option.value),
                      })}
                    >
                      {afterChoices.map((element) => (
                        <option key={element.element_id} value={element.element_id}>#{element.seq} {element.desc}</option>
                      ))}
                    </select>
                  </label>
                  {candidate && group.after_element_ids.length === 0 && (
                    <button
                      type="button"
                      className="btn sm ghost"
                      onClick={() => updateGroup(index, { after_element_ids: [candidate.element_id] })}
                    >
                      采用候选 #{candidate.seq}
                    </button>
                  )}
                  <label>
                    变化类型
                    <select
                      name={`change_type_${index}`}
                      value={group.change_type}
                      required
                      onChange={(event) => updateGroup(index, {
                        change_type: event.target.value as AttributionDraftGroup['change_type'],
                      })}
                    >
                      {Object.entries(changeLabels).map(([value, label]) => (
                        <option key={value} value={value}>{label}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    原因 / 说明
                    <textarea
                      name={`reason_${index}`}
                      value={group.reason}
                      maxLength={256}
                      required={group.change_type === 'removed' || group.change_type === 'unmatched'}
                      onChange={(event) => updateGroup(index, { reason: event.target.value })}
                    />
                  </label>
                  <button
                    type="button"
                    className="btn sm ghost"
                    onClick={() => setGroups((current) => current.filter((_, groupIndex) => groupIndex !== index))}
                    aria-label={`删除映射组 ${index + 1}`}
                  >
                    删除组
                  </button>
                  {beforeId && !candidate && !group.after_element_ids.length && (
                    <small className="lsc-muted">无自动候选；请手动选择后版要素或标记消除/待核对。</small>
                  )}
                </fieldset>
              );
            })}
            <div className="lsc-attribution-actions">
              <button
                type="button"
                className="btn sm ghost"
                onClick={() => setGroups((current) => [...current, {
                  before_element_ids: [],
                  after_element_ids: [],
                  change_type: '',
                  reason: '',
                }])}
              >
                新增映射组
              </button>
              <button type="submit" className="btn primary sm" disabled={busy}>
                {busy ? '保存中…' : `保存人工映射 · v${row.after_version}`}
              </button>
            </div>
            {formError && <p className="lsc-attribution-error" role="alert">{formError}</p>}
          </form>
          {savedMappings && measure.after_bol_version === row.after_version && (
            <button type="button" className="btn sm" disabled={busy} onClick={() => void onVerify(measure.case_id)}>
              {busy ? '验证中…' : '确认验证并回写 Case CT'}
            </button>
          )}
        </>
      )}
    </details>
  );
}

function LinkedMeasures({
  measures,
  row,
  busy,
  onSaveAttribution,
  onVerify,
}: {
  measures: LineScenarioOptions['stations'][number]['linked_measures'];
  row: LineScenarioResult['rows'][number];
  busy: boolean;
  onSaveAttribution: (
    caseId: string,
    payload: { after_bol_version: number; mappings: CaseElementMappingGroup[] },
  ) => Promise<void>;
  onVerify: (caseId: string) => Promise<void>;
}) {
  if (measures.length === 0) return <span className="lsc-muted">无基线关联措施</span>;
  const statusLabel = {
    pending: '待决策',
    accepted: '已采纳',
    rejected: '已拒绝',
    ignored: '已忽略',
  } as const;
  const counts = measures.reduce<Record<keyof typeof statusLabel, number>>((summary, measure) => {
    summary[measure.status] += 1;
    return summary;
  }, { pending: 0, accepted: 0, rejected: 0, ignored: 0 });
  const manualConfirmedCount = measures.filter((measure) => measure.verified_at && measure.after_ct === null).length;
  const retestVerifiedCount = measures.filter((measure) => measure.after_ct !== null).length;
  return (
    <details className="lsc-measure-details">
      <summary>{measures.length} 项关联措施</summary>
      <span className="lsc-measure-print">
        {`共${measures.length}项：待${counts.pending} 采${counts.accepted} 拒${counts.rejected} 忽${counts.ignored} 人工确认${manualConfirmedCount} 复测验证${retestVerifiedCount}`}
      </span>
      <ul>
        {measures.map((measure) => (
          <li key={measure.case_id}>
            <span>{measure.measure}</span>
            <span className={`lsc-case-status ${measure.status}`}>{statusLabel[measure.status]}</span>
            {measure.after_ct !== null
              ? <span className="lsc-case-progress">复测已验证</span>
              : measure.verified_at
                ? <span className="lsc-case-progress">人工确认效果</span>
              : measure.actual_completed_at
                ? <span className="lsc-case-progress">已回填实施</span>
                : measure.status === 'accepted'
                  ? <span className="lsc-case-progress">未回填实施</span>
                  : null}
            <CaseAttributionEditor
              measure={measure}
              row={row}
              busy={busy}
              onSave={onSaveAttribution}
              onVerify={onVerify}
            />
          </li>
        ))}
      </ul>
    </details>
  );
}

export default function LineScenarioComparison({ anchorStationId, taskId, onBack, backLabel = '工位对比' }: Props) {
  const [options, setOptions] = useState<LineScenarioOptions | null>(null);
  const [result, setResult] = useState<LineScenarioResult | null>(null);
  const [selections, setSelections] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadOptions = useCallback(async (alive: () => boolean) => {
    setBusy(true);
    setError(null);
    setOptions(null);
    setResult(null);
    try {
      const next = await api.lineScenarioOptions(anchorStationId, taskId);
      if (!alive()) return;
      const initialSelections = next.stations.reduce<Record<string, number>>((acc, station) => {
        acc[station.station_id] = defaultScenarioVersion(station);
        return acc;
      }, {});
      setOptions(next);
      setSelections(initialSelections);
      const initial = next.stations.map((station) => ({
        station_id: station.station_id,
        after_version: defaultScenarioVersion(station),
      }));
      const preview = await api.lineScenario(anchorStationId, taskId, next.source, initial);
      if (alive()) setResult(preview);
    } catch (err) {
      if (alive()) setError(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      if (alive()) setBusy(false);
    }
  }, [anchorStationId, taskId]);

  useEffect(() => {
    let active = true;
    void loadOptions(() => active);
    return () => { active = false; };
  }, [loadOptions]);

  const runScenario = async () => {
    if (!options) return;
    setBusy(true);
    setError(null);
    try {
      const request = options.stations.map((station) => ({
        station_id: station.station_id,
        after_version: selections[station.station_id] ?? defaultScenarioVersion(station),
      }));
      setResult(await api.lineScenario(anchorStationId, taskId, options.source, request));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : (err as Error).message);
      setResult(null);
    } finally {
      setBusy(false);
    }
  };

  const refreshScenario = async () => {
    const latestOptions = await api.lineScenarioOptions(anchorStationId, taskId);
    const request = latestOptions.stations.map((station) => ({
      station_id: station.station_id,
      after_version: selections[station.station_id] ?? defaultScenarioVersion(station),
    }));
    const latestResult = await api.lineScenario(anchorStationId, taskId, latestOptions.source, request);
    setOptions(latestOptions);
    setResult(latestResult);
  };

  const saveAttribution = async (
    caseId: string,
    payload: { after_bol_version: number; mappings: CaseElementMappingGroup[] },
  ) => {
    setBusy(true);
    setError(null);
    try {
      await api.cases.saveAttribution(caseId, payload);
      await refreshScenario();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const verifyCase = async (caseId: string) => {
    setBusy(true);
    setError(null);
    try {
      await api.cases.verifyComparison(caseId);
      await refreshScenario();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const maxCt = result
    ? Math.max(1, ...result.rows.flatMap((row) => [row.before.ct, row.after.ct]))
    : 1;
  const sourceName = options ? sourceLabel(options.source_line) : '';

  return (
    <section className="lsc-page" aria-labelledby="lsc-title">
      <header className="lsc-page-head">
        <div>
          <p className="lsc-eyebrow">改善对比 · 产线场景</p>
          <h1 id="lsc-title">{options?.task.name ?? '产线改善对比'}</h1>
          {options && <p className="lsc-context">{options.task.task_no} · {options.task.line_id} · {sourceName}</p>}
        </div>
        <div className="lsc-head-actions no-print">
          <button type="button" className="btn sm" onClick={onBack}>{backLabel}</button>
          <button type="button" className="btn sm" disabled={!result || busy} onClick={() => window.print()}>打印 / PDF</button>
        </div>
      </header>

      <p className="lsc-scope-note">
        改善前取任务锁定版本（无快照时读原始 BOL）；受影响工位选择已提交的同源复测版，沿用数据不计入复测。
      </p>

      {error && <div className="error-banner" role="alert">{error}</div>}
      {busy && <div className="lsc-loading" role="status">正在计算指定版本的产线场景…</div>}

      {options && (
        <section className="lsc-version-card no-print" aria-labelledby="lsc-version-heading">
          <div className="lsc-section-head">
            <div><h2 id="lsc-version-heading">改善后版本组合</h2><p>默认采用最新复测版；未变化工位请切回“沿用基线”。</p></div>
            <button type="button" className="btn primary sm" disabled={busy} onClick={() => void runScenario()}>
              {busy ? '计算中…' : '计算场景'}
            </button>
          </div>
          <div className="lsc-version-grid">
            {options.stations.map((station) => (
              <label className="lsc-version-row" key={station.station_id} htmlFor={`lsc-version-${station.station_id}`}>
                <span className="lsc-version-station">
                  <strong>{station.station_code}</strong>
                  <span>{station.station_name}</span>
                </span>
                <span className="lsc-version-baseline">{scenarioVersionLabel(station.baseline_origin, station.baseline_version)}</span>
                <select
                  id={`lsc-version-${station.station_id}`}
                  value={selections[station.station_id] ?? defaultScenarioVersion(station)}
                  onChange={(event) => {
                    setSelections((current) => ({ ...current, [station.station_id]: Number(event.target.value) }));
                    setResult(null);
                    setError(null);
                  }}
                  disabled={busy}
                >
                  <option value={station.baseline_version}>沿用{station.baseline_origin === 'original' ? '原BOL' : '任务基线'} v{station.baseline_version}</option>
                  {station.available_versions.filter((version) => version !== station.baseline_version).map((version) => (
                    <option key={version} value={version}>复测版 v{version}</option>
                  ))}
                </select>
              </label>
            ))}
          </div>
        </section>
      )}

      {result && (
        <>
          {result.warnings.map((warning) => <div className="lsc-warning" role="note" key={warning}>{warning}</div>)}
          <section className="lsc-kpis" aria-label="产线改善对比关键指标">
            <SummaryCard
              label="瓶颈工位 / 瓶颈 CT"
              before={bottleneckText(result.before)}
              after={bottleneckText(result.after)}
              change={signed(result.delta.bottleneck_ct_s)}
              note={result.delta.bottleneck_ct_s > 0 ? '瓶颈工时降低' : result.delta.bottleneck_ct_s < 0 ? '瓶颈工时增加' : '瓶颈工时无变化'}
            />
            <SummaryCard
              label="工位平衡率"
              before={`${result.before.balance_rate.toFixed(1)}%`}
              after={`${result.after.balance_rate.toFixed(1)}%`}
              change={signed(result.delta.balance_rate_pp, ' 个百分点')}
            />
            <SummaryCard
              label="单件总作业内容"
              before={seconds(result.before.total_ct_s)}
              after={seconds(result.after.total_ct_s)}
              change={signed(result.delta.work_content_s)}
              note="不等同于产线瓶颈节拍变化"
            />
            <SummaryCard
              label="复测覆盖率"
              before={`${result.coverage.station_count} 个工位`}
              after={`${result.coverage.retested_count} 个工位复测`}
              change={`${result.coverage.retested_pct.toFixed(1)}%`}
              note={`${result.coverage.reused_count} 个工位沿用基线`}
            />
          </section>

          <section className="lsc-benefit" aria-labelledby="lsc-benefit-heading">
            <div>
              <h2 id="lsc-benefit-heading">任务级年化收益</h2>
              <p>项目 {options?.task.no_project ? '无项目（创建时明确选择）' : options?.task.project_number || '未绑定'} · 按瓶颈 CT 节省折算</p>
            </div>
            {result.benefit ? (
              <div className="lsc-benefit-result">
                <strong>
                  {result.benefit.annual_yuan === null ? '待配置' : yuan(result.benefit.annual_yuan)}
                  <small>{result.benefit.annual_yuan === null ? '工厂费率' : '/年'}</small>
                </strong>
                <span>
                  {result.benefit.annual_saved_hours.toLocaleString('zh-CN', { maximumFractionDigits: 2 })} 工时/年 ×
                  {' '}{result.benefit.rate_yuan_per_hour === null
                    ? '待配置工厂小时费率'
                    : `${result.benefit.rate_yuan_per_hour} 元/工时`}
                </span>
                <small>
                  {result.benefit.saved_s_per_unit.toFixed(2)} 秒/件 × {result.benefit.annual_volume.toLocaleString('zh-CN')}
                  {' '}件（{result.benefit.volume_year} 年 Volume）÷ 3600
                </small>
                {result.benefit.annual_yuan !== null && result.benefit.annual_yuan < 0
                  && <small>瓶颈 CT 增加，收益为负值</small>}
              </div>
            ) : (
              <p className="lsc-benefit-missing">缺少年度 Volume，无法计算年节省工时与金额。</p>
            )}
          </section>

          <section className="lsc-composition" aria-labelledby="lsc-composition-heading">
            <div className="lsc-section-head">
              <div><h2 id="lsc-composition-heading">工位负荷构成</h2><p>前后共用同一 CT 刻度。</p></div>
              <div className="lsc-legend" aria-label="作业类别图例">
                <span><i className="lsc-va" />VA</span><span><i className="lsc-rnva" />RNVA</span><span><i className="lsc-nva" />NVA</span><span><i className="lsc-gap" />至瓶颈余量</span>
              </div>
            </div>
            <div className="lsc-charts">
              <ScenarioChart result={result} side="before" maxCt={maxCt} />
              <ScenarioChart result={result} side="after" maxCt={maxCt} />
            </div>
          </section>

          <section className="lsc-station-table-card" aria-labelledby="lsc-station-table-heading">
            <div className="lsc-section-head">
              <div><h2 id="lsc-station-table-heading">逐工位对比</h2><p>净 ΔCT 为权威值；负值表示工时增加。</p></div>
            </div>
            <div className="lsc-table-wrap" role="region" aria-label="逐工位前后对比数据表，可横向滚动" tabIndex={0}>
              <table className="lsc-station-table">
                <caption>{options?.task.line_id} 工位改善前基线与改善后场景数据</caption>
                <thead>
                  <tr>
                    <th scope="col">Code / 工位</th><th scope="col">状态</th><th scope="col">版本</th>
                    <th scope="col" className="num">CT前</th><th scope="col" className="num">CT后</th><th scope="col" className="num">节省 ΔCT</th>
                    <th scope="col" className="num">VA前→后</th><th scope="col" className="num">RNVA前→后</th><th scope="col" className="num">NVA前→后</th><th scope="col">样本 / 异常</th><th scope="col">基线关联措施</th>
                  </tr>
                </thead>
                <tbody>
                  {result.rows.map((row) => (
                    <tr key={row.station_id} className={row.status === 'reused' ? 'lsc-row-reused' : undefined}>
                      <th scope="row"><span className="mono">{row.station_code}</span><small>{row.station_name}</small></th>
                      <td><span className={`lsc-state ${row.status}`}>{row.status === 'retested' ? '已复测' : row.baseline_origin === 'original' ? '沿用原BOL' : '沿用基线'}</span></td>
                      <td className="mono">{scenarioVersionLabel(row.baseline_origin, row.baseline_version)} → {scenarioVersionLabel(row.status === 'reused' ? row.baseline_origin : 'task', row.after_version)}</td>
                      <td className="num">{seconds(row.before.ct)}</td>
                      <td className="num">{seconds(row.after.ct)}</td>
                      <td className={`num ${row.delta_ct < 0 ? 'lsc-worse' : row.delta_ct > 0 ? 'lsc-better' : ''}`}>{signed(row.delta_ct)}</td>
                      <td className="num">{seconds(row.before.va)} → {seconds(row.after.va)}</td>
                      <td className="num">{seconds(row.before.rnva)} → {seconds(row.after.rnva)}</td>
                      <td className="num">{seconds(row.before.nva)} → {seconds(row.after.nva)}</td>
                      <td>{row.quality.after.sample_count ?? '—'} 循环 / {row.quality.after.outlier_count} 异常</td>
                      <td>
                        <LinkedMeasures
                          measures={options?.stations.find((station) => station.station_id === row.station_id)?.linked_measures ?? []}
                          row={row}
                          busy={busy}
                          onSaveAttribution={saveAttribution}
                          onVerify={verifyCase}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="lsc-element-list">
              {result.rows.filter((row) => row.element_comparison).map((row) => (
                <article className="lsc-element-card" key={row.station_id}>
                  <div className="lsc-element-card-head">
                    <strong>{row.station_code} · 要素差异</strong>
                    <a className="btn sm ghost no-print" href={taskRouteHref(`#/cases/${encodeURIComponent(row.station_id)}`, taskId)}>查看改善闭环</a>
                  </div>
                  <ElementChanges row={row} />
                </article>
              ))}
            </div>
          </section>

          <footer className="lsc-report-note">
            <strong>口径</strong>
            <span>平衡率 = Σ工位 CT ÷（工位数 × 最大 CT）；瓶颈 CT 与单件总作业内容分别统计。要素配对仅作归因参考。生成于 {new Date(result.generated_at).toLocaleString()}。</span>
          </footer>
        </>
      )}
    </section>
  );
}
