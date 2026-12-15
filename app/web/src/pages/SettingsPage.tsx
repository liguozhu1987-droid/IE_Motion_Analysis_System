import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  api, ApiError, RULE_META,
  type AiWasteValidationPolicy, type BenefitFactoryOption, type BenefitParamsFactory,
  type RuleContent, type RuleSetMeta, type RuleSnapshotEntry,
  type WasteEcrsAction, type WasteValidationDisposition,
} from '../api';
import { useAuth } from '../auth';
import SelectMenu from '../components/SelectMenu';

/** 规则展示顺序（与后端 RULE_CODES 对齐） */
const RULE_ORDER = ['va_rules', 'waste_triggers', 'ecrsa_map', 'redline_keywords', 'benefit_params', 'motion_standard', 'motion_economy', 'cycle_sample_policy', 'ai_waste_validation'];
const WASTE_POLICY_RULES: Array<keyof AiWasteValidationPolicy['dispositions']> = [
  'W1.4', 'W1.5', 'W1.6', 'W2.1', 'W2.2', 'W3.1', 'W3.2', 'W3.4', 'W3.5',
];
const WASTE_POLICY_ACTIONS: WasteEcrsAction[] = ['E', 'C', 'R', 'S'];
const DEFAULT_WASTE_SPLIT_DIMENSIONS = ['物料对象', '起止位置', '方向/角度', '工序阶段', '作业条件', '改善措施'];
const WASTE_POLICY_THRESHOLDS: Array<[keyof AiWasteValidationPolicy['thresholds'], string, number]> = [
  ['findingEvidenceMinChars', '浪费点证据最少字符', 250],
  ['anchorMinChars', '原文锚点最少连续字符', 30],
  ['issueTextMinChars', '问题/建议最少字符', 250],
  ['findingsPerTypeMax', '单类浪费点上限', 30],
  ['findingsTotalMax', '浪费点总上限', 100],
  ['issuesPerElementMax', '单要素问题引用上限', 20],
  ['issuesTotalMax', '问题条目总上限（建议≥24）', 50],
  ['issueElementsPerProblemRecommendedMax', '单条问题建议关联要素数', 10],
];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function readWasteValidationPolicy(value: Record<string, unknown>): AiWasteValidationPolicy {
  const thresholds = value.thresholds;
  const va = value.va;
  const dispositions = value.dispositions;
  if (typeof value.rv !== 'string' || !isRecord(thresholds) || !isRecord(va)
    || !isRecord(va.actionTerms) || !isRecord(dispositions)) {
    throw new Error('服务端返回的 AI 浪费校验策略结构无效，请联系管理员');
  }
  const numberField = (section: Record<string, unknown>, key: string): number => {
    const field = section[key];
    if (typeof field !== 'number' || !Number.isFinite(field)) {
      throw new Error(`AI 浪费校验策略字段 ${key} 无效`);
    }
    return field;
  };
  const stringList = (field: unknown, name: string): string[] => {
    if (!Array.isArray(field) || field.some((item) => typeof item !== 'string')) {
      throw new Error(`AI 浪费校验策略字段 ${name} 无效`);
    }
    return field;
  };
  const allowedEcrs = stringList(va.allowedEcrs, 'allowedEcrs');
  if (allowedEcrs.some((action) => !WASTE_POLICY_ACTIONS.includes(action as WasteEcrsAction))) {
    throw new Error('AI 浪费校验策略包含未知 ECRS 枚举');
  }
  const actionTerms = {
    E: stringList(va.actionTerms.E, 'actionTerms.E'),
    C: stringList(va.actionTerms.C, 'actionTerms.C'),
    R: stringList(va.actionTerms.R, 'actionTerms.R'),
  };
  const issueGranularity = value.issueGranularity;
  let issueSplitDimensions = DEFAULT_WASTE_SPLIT_DIMENSIONS;
  if (issueGranularity !== undefined) {
    if (!isRecord(issueGranularity)) throw new Error('AI 浪费校验策略字段 issueGranularity 无效');
    issueSplitDimensions = stringList(issueGranularity.splitDimensions, 'issueGranularity.splitDimensions');
  }
  if (issueSplitDimensions.length < 1 || issueSplitDimensions.length > 10
    || issueSplitDimensions.some((dimension) => !dimension.trim() || dimension.length > 32 || /[\r\n]/.test(dimension))) {
    throw new Error('AI 浪费校验策略问题拆分维度必须是 1~10 个有效名称，每项不超过 32 个字符');
  }
  const parsedDispositions = {} as AiWasteValidationPolicy['dispositions'];
  for (const code of WASTE_POLICY_RULES) {
    const disposition = dispositions[code];
    if (disposition !== 'reject' && disposition !== 'review') {
      throw new Error(`AI 浪费校验策略 ${code} 处置值无效`);
    }
    parsedDispositions[code] = disposition as WasteValidationDisposition;
  }
  return {
    rv: value.rv,
    thresholds: {
      findingEvidenceMinChars: numberField(thresholds, 'findingEvidenceMinChars'),
      anchorMinChars: numberField(thresholds, 'anchorMinChars'),
      issueTextMinChars: numberField(thresholds, 'issueTextMinChars'),
      findingsPerTypeMax: numberField(thresholds, 'findingsPerTypeMax'),
      findingsTotalMax: numberField(thresholds, 'findingsTotalMax'),
      issuesPerElementMax: numberField(thresholds, 'issuesPerElementMax'),
      issuesTotalMax: numberField(thresholds, 'issuesTotalMax'),
      issueElementsPerProblemRecommendedMax: typeof thresholds.issueElementsPerProblemRecommendedMax === 'number'
        ? numberField(thresholds, 'issueElementsPerProblemRecommendedMax')
        : 3,
    },
    issueGranularity: { splitDimensions: issueSplitDimensions },
    va: {
      allowedEcrs: allowedEcrs as WasteEcrsAction[],
      actionTerms,
      negationTerms: stringList(va.negationTerms, 'negationTerms'),
      negationWindowChars: numberField(va, 'negationWindowChars'),
    },
    dispositions: parsedDispositions,
  };
}

interface FactoryRateRow extends BenefitParamsFactory, BenefitFactoryOption {}

const isFactoryRateArray = (value: unknown): value is BenefitParamsFactory[] =>
  Array.isArray(value) && value.every((factory: unknown) =>
    isRecord(factory)
    && typeof factory.factory_code === 'string'
    && (factory.rate_yuan_per_hour === undefined
      || factory.rate_yuan_per_hour === null
      || (typeof factory.rate_yuan_per_hour === 'number' && Number.isFinite(factory.rate_yuan_per_hour)))
    && (factory.configured_by === undefined || factory.configured_by === null || typeof factory.configured_by === 'string')
    && (factory.configured_at === undefined || factory.configured_at === null || typeof factory.configured_at === 'string'));

const isFactoryOptionArray = (value: unknown): value is BenefitFactoryOption[] =>
  Array.isArray(value) && value.every((factory: unknown) =>
    isRecord(factory)
    && typeof factory.factory_id === 'number'
    && typeof factory.factory_code === 'string'
    && typeof factory.factory_name === 'string');

const toFactoryRows = (
  catalog: BenefitFactoryOption[],
  configured: BenefitParamsFactory[],
): FactoryRateRow[] => {
  const savedFactories = Array.isArray(configured) ? configured : [];
  const availableFactories = Array.isArray(catalog) ? catalog : [];
  const saved = new Map(savedFactories.map((factory) => [factory.factory_code.toUpperCase(), factory]));
  const rows = availableFactories.map((factory) => ({
    ...factory,
    rate_yuan_per_hour: saved.get(factory.factory_code.toUpperCase())?.rate_yuan_per_hour ?? null,
    configured_by: saved.get(factory.factory_code.toUpperCase())?.configured_by,
    configured_at: saved.get(factory.factory_code.toUpperCase())?.configured_at,
  }));
  const activeCodes = new Set(availableFactories.map((factory) => factory.factory_code.toUpperCase()));
  return [
    ...rows,
    ...savedFactories.filter((factory) => !activeCodes.has(factory.factory_code.toUpperCase()))
      .map((factory) => ({
        factory_id: -1,
        factory_code: factory.factory_code,
        factory_name: `${factory.factory_code}（CMC 当前未启用）`,
        rate_yuan_per_hour: factory.rate_yuan_per_hour,
        configured_by: factory.configured_by,
        configured_at: factory.configured_at,
      })),
  ];
};

/**
 * 设置中心（v3.4 · #/settings）：解决信息架构诊断中的"入口埋没"。
 *  - 收益参数：只维护工厂小时费率；年节省工时在任务级产线对比中按年度 Volume 与瓶颈 CT 差计算。
 *  - 规则库：规则集版本/来源总览 + 生效内容查看/编辑 + 发布新版本（发布立即全站生效，可追溯）。
 * 权限：settings:benefit-read/write（收益参数）、rule:read/write（规则库），按权限显示页签与按钮。
 */
export default function SettingsPage() {
  const { can, user } = useAuth();
  const canParams = can('settings:benefit-read');
  const canParamsWrite = can('settings:benefit-write');
  const canRules = can('rule:read');
  const canRuleWrite = can('rule:write');
  const canWriteSamplePolicy = canRuleWrite && Boolean(user?.roles.some((role) => role === 'sys_admin' || role === 'ie_admin'));

  const [tab, setTab] = useState<'params' | 'rules'>(canParams ? 'params' : 'rules');
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /* ---------- 收益参数 ---------- */
  const [version, setVersion] = useState('');
  const [source, setSource] = useState('');
  const [factoryRows, setFactoryRows] = useState<FactoryRateRow[]>([]);
  const [factoryCatalogError, setFactoryCatalogError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [factoryErrors, setFactoryErrors] = useState<Record<string, string>>({});
  const [paramsAttempted, setParamsAttempted] = useState(false);
  const paramsFormRef = useRef<HTMLFormElement>(null);

  const loadParams = useCallback(async () => {
    const res = await api.benefitParams();
    setVersion(String(res.version));
    setSource(res.source);
    if (!isFactoryRateArray(res.factories)) {
      setFactoryRows([]);
      setFactoryCatalogError('收益参数接口未返回工厂费率数组，请更新并重启 API 后重试。');
      setDirty(false);
      setFactoryErrors({});
      setParamsAttempted(false);
      return;
    }
    try {
      const catalog = await api.benefitParamFactories();
      if (!isFactoryOptionArray(catalog)) throw new Error('CMC 工厂目录响应结构无效');
      setFactoryRows(toFactoryRows(catalog, res.factories));
      setFactoryCatalogError(null);
    } catch (err) {
      setFactoryRows(toFactoryRows([], res.factories));
      setFactoryCatalogError(`CMC 工厂清单暂不可用：${(err as Error).message}。当前无法新增或确认工厂小时费率。`);
    }
    setDirty(false);
    setFactoryErrors({});
    setParamsAttempted(false);
  }, []);

  /* ---------- 规则库 ---------- */
  const [snapshot, setSnapshot] = useState<Record<string, RuleSnapshotEntry> | null>(null);
  const [sets, setSets] = useState<RuleSetMeta[]>([]);
  const [code, setCode] = useState<string>('va_rules');
  const [rule, setRule] = useState<RuleContent | null>(null);
  const [text, setText] = useState('');
  const [jsonErr, setJsonErr] = useState<string | null>(null);
  const [wastePolicy, setWastePolicy] = useState<AiWasteValidationPolicy | null>(null);

  const loadRules = useCallback(async () => {
    const [snap, list] = await Promise.all([api.rules.snapshot(), api.rules.sets()]);
    setSnapshot(snap);
    setSets(list);
  }, []);

  const loadContent = useCallback(async (target: string) => {
    setJsonErr(null);
    try {
      const res = await api.rules.content(target);
      setRule(res);
      setText(JSON.stringify(res.content, null, 2));
      setWastePolicy(target === 'ai_waste_validation' ? readWasteValidationPolicy(res.content) : null);
    } catch (err) {
      setRule(null); setText('');
      setWastePolicy(null);
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    if (canParams) loadParams().catch((err) => setError((err as Error).message));
  }, [canParams, loadParams]);

  useEffect(() => {
    if (canRules) loadRules().catch((err) => setError((err as Error).message));
  }, [canRules, loadRules]);

  useEffect(() => {
    if (canRules) loadContent(code).catch(() => { /* loadContent 内已提示 */ });
  }, [canRules, code, loadContent]);

  /* ---------- 收益参数：校验与保存 ---------- */
  const patchFactoryRate = (factoryCode: string, value: string) => {
    const rate = value.trim() === '' ? null : Number(value);
    setFactoryRows((prev) => prev.map((factory) => factory.factory_code === factoryCode
      ? { ...factory, rate_yuan_per_hour: rate }
      : factory));
    setDirty(true);
    if (paramsAttempted) {
      setFactoryErrors((prev) => {
        const copy = { ...prev };
        if (rate !== null && (!Number.isFinite(rate) || rate <= 0)) {
          copy[factoryCode] = '小时费率须大于 0；留空表示该工厂暂不计算收益';
        } else {
          delete copy[factoryCode];
        }
        return copy;
      });
    }
  };

  const saveParams = async () => {
    setParamsAttempted(true);
    setBusy(true); setError(null); setMsg(null);
    const rateErrs: Record<string, string> = {};
    factoryRows.forEach((factory) => {
      const rate = factory.rate_yuan_per_hour;
      if (rate !== null && (!Number.isFinite(rate) || rate <= 0)) {
        rateErrs[factory.factory_code] = '小时费率须大于 0；留空表示该工厂暂不计算收益';
      }
    });
    setFactoryErrors(rateErrs);
    if (Object.keys(rateErrs).length > 0) {
      setError(`有 ${Object.keys(rateErrs).length} 项工厂费率不合法，请按行内提示修正`);
      setBusy(false);
      window.requestAnimationFrame(() => {
        paramsFormRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      });
      return;
    }
    try {
      const factoryPayload = factoryRows.map((factory) => ({
        factory_code: factory.factory_code,
        rate_yuan_per_hour: factory.rate_yuan_per_hour,
        ...(factory.rate_yuan_per_hour === null ? {} : {
          configured_by: user?.displayName || user?.username || 'IE主管',
          configured_at: new Date().toISOString().slice(0, 10),
        }),
      }));
      const res = await api.saveBenefitParams({ factories: factoryPayload });
      setMsg(`已发布参数版本（${res.rule_set_id}）：${factoryPayload.filter((item) => item.rate_yuan_per_hour !== null).length} 个工厂小时费率即刻生效`);
      await loadParams();
    } catch (err) {
      if (err instanceof ApiError && err.hint) setError(`${err.message}（${err.hint}）`);
      else setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  /* ---------- 规则库：发布 ---------- */
  const publish = async () => {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(text);
      setJsonErr(null);
    } catch (err) {
      setJsonErr(`JSON 语法错误：${(err as Error).message}`);
      return;
    }
    const rv = typeof parsed.rv === 'string' ? parsed.rv : '(未写 rv，将沿用旧版本号)';
    if (!window.confirm(`发布「${RULE_META[code]?.name ?? code}」新版本？\n\n版本号：${rv}\n影响：发布后立即全站生效（分析/建议/对比引擎随即使用新规则）；旧版本内容保留，可审计并回滚。`)) return;
    setBusy(true); setError(null); setMsg(null);
    try {
      const res = await api.rules.publish(code, parsed, user?.displayName || user?.username);
      // v3.19：服务端版本号治理——rv 格式非法 400；撞车自动顺延（如 RV1.0→RV1.1）并如实回告
      setMsg(res.bumped
        ? `规则已发布：「${rv}」已发布过，版本号自动顺延为 ${res.version} → ${res.rule_set_id}`
        : `规则已发布：${res.code} → ${res.version ?? res.rule_set_id}`);
      await loadRules();
      await loadContent(code);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const changeWastePolicy = (update: (current: AiWasteValidationPolicy) => AiWasteValidationPolicy) => {
    if (!wastePolicy) return;
    const next = update(wastePolicy);
    setWastePolicy(next);
    setText(JSON.stringify(next, null, 2));
    setJsonErr(null);
  };

  const changeThreshold = (key: keyof AiWasteValidationPolicy['thresholds'], value: number) => {
    changeWastePolicy((current) => ({
      ...current,
      thresholds: { ...current.thresholds, [key]: value },
    }));
  };

  const changeDisposition = (
    code: keyof AiWasteValidationPolicy['dispositions'],
    disposition: WasteValidationDisposition,
  ) => {
    changeWastePolicy((current) => ({
      ...current,
      dispositions: { ...current.dispositions, [code]: disposition },
    }));
  };

  const rollbackRule = async (ruleSetId: string, version: string) => {
    if (!window.confirm(`将历史版本 ${version} 的规则内容重新发布为新版本？\n\n当前版本不会被覆盖，回滚操作会追加审计记录并立即生效。`)) return;
    setBusy(true); setError(null); setMsg(null);
    try {
      const res = await api.rules.rollback(ruleSetId, user?.displayName || user?.username);
      setMsg(`已从 ${version} 回滚并重新发布：${res.version}（${res.rule_set_id}）`);
      await loadRules();
      await loadContent(code);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const historyOfCode = useMemo(() => sets.filter((s) => s.code === code), [sets, code]);
  /** v3.19：版本历史按版本号分组合并——治理前 rv 不递增也放行，收益参数堆积了 56 条同名
   *  RV1.0，逐行平铺既是噪音也掩盖真实版本脉络；合并后一行 = 一个版本号 + 发布次数。 */
  const historyGroups = useMemo(() => {
    const byVer = new Map<string, {
      version: string; count: number; latest: string; latestId: string; active: boolean; by: string;
    }>();
    for (const s of historyOfCode) {
      const cur = byVer.get(s.version);
      if (!cur) byVer.set(s.version, {
        version: s.version, count: 1, latest: String(s.created_at), latestId: s.rule_set_id,
        active: s.is_active === 1, by: s.created_by ?? '—',
      });
      else {
        cur.count += 1;
        if (String(s.created_at) > cur.latest) {
          cur.latest = String(s.created_at);
          cur.latestId = s.rule_set_id;
          cur.by = s.created_by ?? '—';
        }
        if (s.is_active === 1) cur.active = true;
      }
    }
    return [...byVer.values()].sort((a, b) => b.latest.localeCompare(a.latest));
  }, [historyOfCode]);
  const activeSets = useMemo(() => sets.filter((s) => s.is_active === 1), [sets]);

  const tabs = [
    canParams && { key: 'params' as const, label: '收益参数', hint: '工厂小时费率' },
    canRules && { key: 'rules' as const, label: '规则库', hint: '查看与发布生效规则' },
  ].filter(Boolean) as { key: 'params' | 'rules'; label: string; hint: string }[];

  return (
    <div>
      <div className="page-head">
        <h1>设置中心</h1>
        <span className="sub">收益参数与规则库的唯一入口（发布即生效、版本可追溯；公式与口径由规则集统一管理）</span>
      </div>

      {error && <div className="error-banner" role="alert">{error}</div>}
      {msg && <div className="success-banner" role="status">{msg}</div>}

      <div className="set-tabs no-print">
        {tabs.map((t) => (
          <button key={t.key} className={`set-tab${tab === t.key ? ' on' : ''}`} onClick={() => setTab(t.key)}>
            {t.label}<small>{t.hint}</small>
          </button>
        ))}
      </div>

      {tab === 'params' && canParams && (
        <>
          <form
            ref={paramsFormRef}
            action="/config/benefit-params"
            method="post"
            noValidate
            aria-labelledby="benefit-params-heading"
            onSubmit={(event) => { event.preventDefault(); void saveParams(); }}
          >
            <div className="card">
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <div>
                  <h3 id="benefit-params-heading" style={{ margin: 0 }}>收益参数</h3>
                  <p className="muted" style={{ margin: '2px 0 0' }}>
                    只配置工厂小时费率。年节省工时 = 年度 Volume × 瓶颈 CT 节省秒数 ÷ 3600；收益 = 年节省工时 × 工厂小时费率。
                    当前版本 {version || '—'}（来源 {source || '—'}）。
                  </p>
                </div>
                <div className="row">
                  {canParamsWrite && (
                    <button type="submit" className="btn primary sm" disabled={busy || !dirty || Boolean(factoryCatalogError)}>
                      {busy ? '保存中…' : dirty ? '保存并发布' : '无改动'}
                    </button>
                  )}
                  <button type="button" className="btn sm" disabled={busy || !dirty || Boolean(factoryCatalogError)} onClick={() => void loadParams()}>撤销</button>
                </div>
              </div>
              {factoryCatalogError && <div className="error-banner" role="status" style={{ marginTop: 10 }}>{factoryCatalogError}</div>}

              <fieldset style={{ border: 0, margin: '16px 0 0', padding: 0, minWidth: 0 }}>
                <legend style={{ fontWeight: 700, padding: 0 }}>工厂小时费率</legend>
                <p id="factory-rate-help" className="muted" style={{ margin: '0 0 8px' }}>
                  工厂清单来自 CMC；小时费率须大于 0 元/工时。留空表示该工厂暂不计算收益。旧的按产线费率不会自动套用，请核对后录入。
                </p>
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th style={{ minWidth: 180 }}>工厂（CMC）</th>
                        <th style={{ width: 210 }}>小时费率（元/工时）</th>
                        <th>配置人 / 时间</th>
                      </tr>
                    </thead>
                    <tbody>
                      {factoryRows.map((factory, index) => {
                        const inputId = `benefit-factory-rate-${factory.factory_id}-${index}`;
                        const errorId = `benefit-factory-rate-error-${index}`;
                        return (
                          <tr key={factory.factory_code}>
                            <td>{factory.factory_name}（{factory.factory_code}）</td>
                            <td>
                              <label className="sr-only" htmlFor={inputId}>
                                {factory.factory_name}小时费率（元/工时）
                              </label>
                              <input
                                id={inputId}
                                name={`factory_rate_${factory.factory_code}`}
                                className={factoryErrors[factory.factory_code] ? 'in-err' : ''}
                                type="number"
                                min="0.01"
                                step="0.01"
                                inputMode="decimal"
                                value={factory.rate_yuan_per_hour ?? ''}
                                disabled={!canParamsWrite || Boolean(factoryCatalogError) || factory.factory_id === -1}
                                style={{ width: 150 }}
                                aria-invalid={Boolean(factoryErrors[factory.factory_code])}
                                aria-describedby={factoryErrors[factory.factory_code] ? errorId : 'factory-rate-help'}
                                onChange={(event) => patchFactoryRate(factory.factory_code, event.target.value)}
                              />
                              {factoryErrors[factory.factory_code] && (
                                <div id={errorId} style={{ color: 'var(--red)', fontWeight: 600 }}>
                                  {factoryErrors[factory.factory_code]}
                                </div>
                              )}
                            </td>
                            <td className="muted">{factory.configured_by ?? '—'} · {factory.configured_at ?? '—'}</td>
                          </tr>
                        );
                      })}
                      {factoryRows.length === 0 && (
                        <tr><td colSpan={3} className="empty">
                          {factoryCatalogError ? '工厂费率暂不可编辑；请修复 API/CMC 后重试。' : 'CMC 当前没有可配置的活动工厂。'}
                        </td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </fieldset>

              {!canParamsWrite && <div className="muted" style={{ marginTop: 8 }}>当前角色只读（缺少 settings:benefit-write）</div>}
            </div>
          </form>
          <div className="note" style={{ marginTop: 12 }}>
            保存即发布为新的规则版本（rule_set 留痕，可追溯）。旧的日产量、落地率与产线费率配置不再用于收益计算。
          </div>
        </>
      )}

      {tab === 'rules' && canRules && (
        <div className="grid" style={{ gridTemplateColumns: '1fr 1.6fr', alignItems: 'start' }}>
          <div className="card">
            <h3>规则集（{activeSets.length} 组生效）</h3>
            <div className="rule-list">
              {RULE_ORDER.map((c) => {
                const meta = RULE_META[c] ?? { name: c, desc: '' };
                const snap = snapshot?.[c];
                return (
                  <div key={c} className={`rule-row${code === c ? ' on' : ''}`}
                    onClick={() => { setCode(c); void loadContent(c); }}>
                    <div style={{ minWidth: 0 }}>
                      <div className="rule-name">{meta.name}<span className="mono muted"> {c}</span></div>
                      <div className="rule-desc">{meta.desc}</div>
                    </div>
                    <div className="rule-badges">
                      <span className="tag t-blue">{snap?.version ?? '—'}</span>
                      <span className={`tag ${snap?.source === 'db' ? 't-teal' : 't-gray'}`}>{snap?.source === 'db' ? 'DB' : '文件'}</span>
                    </div>
                  </div>
                );
              })}
            </div>
            <p className="muted" style={{ fontSize: 12, margin: '8px 0 0' }}>
              启动自检：全部规则集可加载、DSL 表达式可编译，否则服务拒绝启动（fail-fast）。
            </p>
          </div>

          <div className="card">
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <h3 style={{ margin: 0 }}>{RULE_META[code]?.name ?? code} · 生效内容</h3>
              <div className="row">
                <span className="tag t-gray">{rule?.version ?? '—'}</span>
                <button className="btn sm" onClick={() => void loadContent(code)}>重新载入</button>
                {(code === 'cycle_sample_policy' ? canWriteSamplePolicy : canRuleWrite) && (
                  <button className="btn primary sm" disabled={busy || !text} onClick={() => void publish()}>发布新版本</button>
                )}
              </div>
            </div>
            <p className="muted" style={{ margin: '4px 0 8px', fontSize: 12 }}>
              {code === 'ai_waste_validation'
                ? <>结构化维护判定阈值、单条问题建议关联要素数、VA/ECRS 口径与处置方式；发布后立即生效并生成新版本。</>
                : <>直接编辑 JSON（<b>rv 字段即版本号</b>，发布前请递增，如 RV1.0 → RV1.1）。发布立即全站生效。</>}
            </p>
            {code === 'ai_waste_validation' && wastePolicy ? (
              <div className="waste-policy-editor">
                <div className="note">
                  当前策略版本：<b>{wastePolicy.rv}</b>。选择“人工复核”会明确保存批次告警；VA/ECRS 或证据问题的条目转为“待现场确认”、不提出措施且节省估算为 0。
                </div>
                <section className="card">
                  <h4>证据阈值与数量上限</h4>
                  <div className="note">“问题条目总上限”只限制条数，不能成为合并不同根因的理由；“单条问题建议关联要素数”默认 3，可按工艺调整，但不能覆盖共同根因/同一改善动作条件。独立问题数量超过总上限时，应调高阈值后重新分析。</div>
                  <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' }}>
                    {WASTE_POLICY_THRESHOLDS.map(([key, label, max]) => (
                      <label key={key} className="field">
                        <span>{label}</span>
                        <input type="number" min={1} max={max}
                          value={wastePolicy.thresholds[key]} disabled={!canRuleWrite}
                          onChange={(event) => changeThreshold(key, Number(event.target.value))} />
                      </label>
                    ))}
                  </div>
                  <label className="field" style={{ marginTop: 10 }}>
                    <span>差异时应拆分的问题维度（每行一项）</span>
                    <textarea rows={4} value={wastePolicy.issueGranularity.splitDimensions.join('\n')}
                      disabled={!canRuleWrite}
                      onChange={(event) => changeWastePolicy((current) => ({
                        ...current,
                        issueGranularity: {
                          ...current.issueGranularity,
                          splitDimensions: event.target.value.split(/\r?\n/).map((dimension) => dimension.trim()).filter(Boolean),
                        },
                      }))} />
                  </label>
                  <p className="muted" style={{ marginBottom: 0 }}>
                    限值与拆分维度有服务端范围校验，避免极端设置造成超大输出；共同根因/同一改善动作仍是不可关闭的聚合条件。浪费类型白名单仍在“浪费触发规则”中维护。
                  </p>
                </section>

                <section className="card">
                  <h4>VA / ECRS 判定</h4>
                  <div className="row">
                    <strong>VA 要素允许的 ECRS：</strong>
                    {WASTE_POLICY_ACTIONS.map((action) => (
                      <label key={action} className="filter-item">
                        <input type="checkbox" checked={wastePolicy.va.allowedEcrs.includes(action)}
                          disabled={!canRuleWrite}
                          onChange={(event) => changeWastePolicy((current) => {
                            const selected = current.va.allowedEcrs;
                            const allowedEcrs = event.target.checked
                              ? [...new Set([...selected, action])]
                              : selected.length > 1 ? selected.filter((item) => item !== action) : selected;
                            return { ...current, va: { ...current.va, allowedEcrs } };
                          })} />
                        {action}
                      </label>
                    ))}
                  </div>
                  <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', marginTop: 10 }}>
                    {(['E', 'C', 'R'] as const).map((action) => (
                      <label key={action} className="field">
                        <span>{action} 动作识别词（每行一词）</span>
                        <textarea rows={4} value={wastePolicy.va.actionTerms[action].join('\n')}
                          disabled={!canRuleWrite}
                          onChange={(event) => changeWastePolicy((current) => ({
                            ...current,
                            va: {
                              ...current.va,
                              actionTerms: {
                                ...current.va.actionTerms,
                                [action]: event.target.value.split(/\r?\n/).map((term) => term.trim()).filter(Boolean),
                              },
                            },
                          }))} />
                      </label>
                    ))}
                    <label className="field">
                      <span>否定词（每行一词）</span>
                      <textarea rows={4} value={wastePolicy.va.negationTerms.join('\n')} disabled={!canRuleWrite}
                        onChange={(event) => changeWastePolicy((current) => ({
                          ...current,
                          va: {
                            ...current.va,
                            negationTerms: event.target.value.split(/\r?\n/).map((term) => term.trim()).filter(Boolean),
                          },
                        }))} />
                    </label>
                  </div>
                  <label className="field" style={{ maxWidth: 240, marginTop: 8 }}>
                    <span>否定词识别窗口字符数</span>
                    <input type="number" min={1} max={30} value={wastePolicy.va.negationWindowChars}
                      disabled={!canRuleWrite}
                      onChange={(event) => changeWastePolicy((current) => ({
                        ...current, va: { ...current.va, negationWindowChars: Number(event.target.value) },
                      }))} />
                  </label>
                </section>

                <section className="card">
                  <h4>质量校验失败处置</h4>
                  <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))' }}>
                    {WASTE_POLICY_RULES.map((ruleCode) => (
                      <label key={ruleCode} className="field">
                        <span>{ruleCode} · {{
                          'W1.4': '文本长度', 'W1.5': '重复条目', 'W1.6': '原文锚点/完整分析',
                          'W2.1': 'VA 与建议动作冲突', 'W2.2': 'ECRS 枚举或待确认格式',
                          'W3.1': '单要素引用上限', 'W3.2': '条目数量上限',
                          'W3.4': '全要素覆盖', 'W3.5': '5W2H 完整度',
                        }[ruleCode]}</span>
                        <SelectMenu ariaLabel={`${ruleCode}质量校验失败处置`}
                          value={wastePolicy.dispositions[ruleCode]}
                          options={[
                            { value: 'reject', label: '拒绝整批' },
                            { value: 'review', label: '保留安全结果并标人工复核' },
                          ]}
                          disabled={!canRuleWrite}
                          onChange={(value) => changeDisposition(ruleCode, value as WasteValidationDisposition)}
                          triggerStyle={{ width: '100%' }} />
                      </label>
                    ))}
                  </div>
                  <div className="note" style={{ marginTop: 10 }}>
                    不可关闭的安全不变量：输出结构必填、引用 seq 必须属于当前输入且不得引用异常点、无有效输入/CT 不运行。动态浪费白名单由对应规则集维护；这些规则不允许通过“人工复核”绕过。
                  </div>
                </section>
              </div>
            ) : code === 'ai_waste_validation' ? (
              <div className="muted">正在加载结构化校验策略…</div>
            ) : (
              <textarea
                className={`json-editor mono${jsonErr ? ' in-err' : ''}`}
                value={text}
                readOnly={!canRuleWrite}
                spellCheck={false}
                onChange={(e) => {
                  setText(e.target.value);
                  try { JSON.parse(e.target.value); setJsonErr(null); }
                  catch (err) { setJsonErr(`JSON 语法错误：${(err as Error).message}`); }
                }}
                rows={18}
              />
            )}
            {jsonErr && <div className="error-banner" style={{ marginTop: 8 }}>{jsonErr}</div>}
            {!(code === 'cycle_sample_policy' ? canWriteSamplePolicy : canRuleWrite) && (
              <div className="muted" style={{ marginTop: 8 }}>
                {code === 'cycle_sample_policy' ? '仅系统管理员可修改循环样本规则' : '当前角色只读（缺少 rule:write）'}
              </div>
            )}

            <h4 style={{ marginTop: 14 }}>版本历史（{historyGroups.length} 个版本号{historyOfCode.length !== historyGroups.length ? ` · 共 ${historyOfCode.length} 次发布` : ''}）</h4>
            {historyGroups.length === 0 ? (
              <div className="muted">暂无发布记录（当前生效内容来自文件源或种子）</div>
            ) : (
              <div className="table-scroll">
                <table className="dash-table">
                  <thead><tr><th>版本</th><th>状态</th><th>发布人</th><th>时间</th><th>操作</th></tr></thead>
                  <tbody>
                    {historyGroups.map((s) => (
                      <tr key={s.version}>
                        <td className="mono">{s.version}{s.count > 1 && <span className="tag t-gray" style={{ marginLeft: 6 }} title="治理前的同名重复发布（已修复：撞车自动顺延）">×{s.count}</span>}</td>
                        <td>{s.active ? <span className="tag t-teal">生效</span> : <span className="tag t-gray">历史</span>}</td>
                        <td>{s.by}</td>
                        <td className="muted">{s.latest.slice(0, 16).replace('T', ' ')}</td>
                        <td>
                          {!s.active && (code === 'cycle_sample_policy' ? canWriteSamplePolicy : canRuleWrite) && (
                            <button className="btn sm" disabled={busy}
                              onClick={() => void rollbackRule(s.latestId, s.version)}>
                              回滚为新版本
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="muted" style={{ fontSize: 12, margin: '8px 0 0' }}>
              回滚会用历史内容发布一个新的活动版本；旧版本与操作人/时间记录保留，不覆盖历史。
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
