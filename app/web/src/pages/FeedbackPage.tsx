import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { ApiError, api, type SystemFeedbackVo } from '../api';
import { useAuth } from '../auth';
import SelectMenu from '../components/SelectMenu';

type FeedbackTab = 'submit' | 'mine' | 'manage';
type FeedbackDraft = {
  category: SystemFeedbackVo['category'];
  area: SystemFeedbackVo['area'];
  impact: SystemFeedbackVo['impact'];
  frequency: SystemFeedbackVo['frequency'];
  title: string;
  description: string;
  reproduction_steps: string;
  expected_behavior: string;
  actual_behavior: string;
};

const INITIAL_DRAFT: FeedbackDraft = {
  category: 'bug',
  area: 'other',
  impact: 'medium',
  frequency: 'unknown',
  title: '',
  description: '',
  reproduction_steps: '',
  expected_behavior: '',
  actual_behavior: '',
};

const CATEGORIES: { value: SystemFeedbackVo['category']; label: string }[] = [
  { value: 'bug', label: '系统 Bug' },
  { value: 'feature', label: '功能建议' },
  { value: 'question', label: '使用问题' },
  { value: 'other', label: '其他' },
];

const AREAS: { value: SystemFeedbackVo['area']; label: string }[] = [
  { value: 'workbench', label: '分解工作台' },
  { value: 'tasks', label: '改善任务 / 我的工作台' },
  { value: 'analysis', label: '分析与对比' },
  { value: 'exports', label: '导出报表' },
  { value: 'ai', label: 'AI 功能' },
  { value: 'master_data', label: '主数据 / 标准库' },
  { value: 'accounts', label: '登录 / 权限' },
  { value: 'other', label: '其他' },
];

const IMPACTS: { value: SystemFeedbackVo['impact']; label: string }[] = [
  { value: 'low', label: '低：轻微影响，可绕过' },
  { value: 'medium', label: '中：影响部分操作' },
  { value: 'high', label: '高：关键功能受阻' },
  { value: 'critical', label: '紧急：多人无法使用 / 数据风险' },
];

const FREQUENCIES: { value: SystemFeedbackVo['frequency']; label: string }[] = [
  { value: 'once', label: '仅一次' },
  { value: 'intermittent', label: '偶尔发生' },
  { value: 'always', label: '每次发生' },
  { value: 'unknown', label: '不确定' },
];

const STATUS_LABEL: Record<SystemFeedbackVo['status'], string> = {
  new: '新提交',
  triaging: '分诊中',
  needs_info: '待补充信息',
  planned: '已计划',
  in_progress: '处理中',
  resolved: '已解决',
  closed: '已关闭',
  duplicate: '重复反馈',
  rejected: '不采纳',
};

const PRIORITIES: { value: SystemFeedbackVo['priority']; label: string }[] = [
  { value: 'low', label: '低' },
  { value: 'normal', label: '普通' },
  { value: 'high', label: '高' },
  { value: 'urgent', label: '紧急' },
];

const STATUSES = Object.entries(STATUS_LABEL) as [SystemFeedbackVo['status'], string][];
const ROUTES = new Set([
  'dashboard', 'stations', 'improvements', 'settings', 'standard', 'master', 'ai-config', 'ai-usage',
  'videos', 'tasks', 'my-workbench', 'workbench', 'analysis', 'line-analysis', 'exports', 'compare',
  'diff', 'admin-users', 'ai-suggestions', 'ai-segment', 'ai-waste', 'cases', 'help', 'feedback',
]);

function currentRouteKey(): string {
  const route = window.location.hash.replace(/^#\/?/, '').split(/[/?]/, 1)[0] || 'unknown';
  return ROUTES.has(route) ? route : 'unknown';
}

function errorText(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return error instanceof Error ? error.message : '请求失败，请稍后重试';
}

function displayDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function FeedbackCard({
  item,
  admin,
  canManage,
  busy,
  onTriage,
  onExport,
}: {
  item: SystemFeedbackVo;
  admin: boolean;
  canManage: boolean;
  busy: boolean;
  onTriage: (id: string, patch: Parameters<typeof api.systemFeedback.updateTriage>[1]) => Promise<void>;
  onExport: (id: string, format: 'markdown' | 'json') => Promise<void>;
}) {
  const [status, setStatus] = useState(item.status);
  const [priority, setPriority] = useState(item.priority);
  const [assignedTo, setAssignedTo] = useState(item.assigned_to ?? '');
  const [notes, setNotes] = useState(item.triage_notes ?? '');
  const [rootCause, setRootCause] = useState(item.root_cause ?? '');
  const [resolution, setResolution] = useState(item.resolution ?? '');
  const [verification, setVerification] = useState(item.verification ?? '');
  const [fixVersion, setFixVersion] = useState(item.fix_version ?? '');

  useEffect(() => {
    setStatus(item.status);
    setPriority(item.priority);
    setAssignedTo(item.assigned_to ?? '');
    setNotes(item.triage_notes ?? '');
    setRootCause(item.root_cause ?? '');
    setResolution(item.resolution ?? '');
    setVerification(item.verification ?? '');
    setFixVersion(item.fix_version ?? '');
  }, [item]);

  const area = AREAS.find((option) => option.value === item.area)?.label ?? item.area;
  const category = CATEGORIES.find((option) => option.value === item.category)?.label ?? item.category;
  const impact = IMPACTS.find((option) => option.value === item.impact)?.label ?? item.impact;
  const dirty = status !== item.status || priority !== item.priority || assignedTo !== (item.assigned_to ?? '')
    || notes !== (item.triage_notes ?? '') || rootCause !== (item.root_cause ?? '')
    || resolution !== (item.resolution ?? '') || verification !== (item.verification ?? '')
    || fixVersion !== (item.fix_version ?? '');

  return (
    <details className="feedback-card">
      <summary>
        <span className="feedback-card-title">
          <strong>{item.title}</strong>
          <small>{category} · {area} · {STATUS_LABEL[item.status]}</small>
        </span>
        <span className="feedback-card-meta">{displayDate(item.created_at)}</span>
      </summary>
      <div className="feedback-card-body">
        <div className="feedback-meta">
          <span>影响：{impact}</span>
          <span>优先级：{PRIORITIES.find((option) => option.value === item.priority)?.label ?? item.priority}</span>
          <span>频率：{item.frequency}</span>
          {admin && <span>提交人：{item.created_by_display_name}（{item.created_by_username}）</span>}
        </div>
        <FeedbackText label="问题 / 建议描述" value={item.description} />
        <FeedbackText label="复现步骤" value={item.reproduction_steps} />
        <FeedbackText label="预期行为" value={item.expected_behavior} />
        <FeedbackText label="实际行为" value={item.actual_behavior} />
        <FeedbackText label="环境" value={[item.route_key && `页面：${item.route_key}`, item.browser_info].filter(Boolean).join('\n')} />
        {(item.triage_notes || item.root_cause || item.resolution || item.verification) && (
          <section className="feedback-triage-summary">
            <h4>处理记录</h4>
            <FeedbackText label="分诊备注" value={item.triage_notes} />
            <FeedbackText label="根因" value={item.root_cause} />
            <FeedbackText label="处理方案" value={item.resolution} />
            <FeedbackText label="验证结果" value={item.verification} />
            {item.fix_version && <p>修复版本：{item.fix_version}</p>}
          </section>
        )}
        <div className="feedback-card-actions">
          <button type="button" className="btn sm" disabled={busy} onClick={() => void onExport(item.feedback_id, 'markdown')}>
            导出 Agent Markdown
          </button>
          <button type="button" className="btn sm" disabled={busy} onClick={() => void onExport(item.feedback_id, 'json')}>
            导出 JSON
          </button>
        </div>
        {admin && canManage && (
          <section className="feedback-triage">
            <h4>管理员分诊</h4>
            <div className="feedback-form-grid">
              <label className="field">
                <span>状态</span>
                <SelectMenu ariaLabel="分诊状态" value={status}
                  options={STATUSES.map(([value, label]) => ({ value, label }))}
                  onChange={(value) => setStatus(value as SystemFeedbackVo['status'])}
                  triggerStyle={{ width: '100%' }} />
              </label>
              <label className="field">
                <span>优先级</span>
                <SelectMenu ariaLabel="分诊优先级" value={priority}
                  options={PRIORITIES}
                  onChange={(value) => setPriority(value as SystemFeedbackVo['priority'])}
                  triggerStyle={{ width: '100%' }} />
              </label>
              <label className="field">
                <span>负责人（用户名）</span>
                <input maxLength={64} value={assignedTo} onChange={(event) => setAssignedTo(event.target.value)} />
              </label>
              <label className="field">
                <span>修复版本</span>
                <input maxLength={64} value={fixVersion} onChange={(event) => setFixVersion(event.target.value)} />
              </label>
            </div>
            <label className="field">
              <span>分诊备注</span>
              <textarea rows={2} maxLength={4000} value={notes} onChange={(event) => setNotes(event.target.value)} />
            </label>
            <label className="field">
              <span>根因分析</span>
              <textarea rows={2} maxLength={4000} value={rootCause} onChange={(event) => setRootCause(event.target.value)} />
            </label>
            <label className="field">
              <span>处理方案</span>
              <textarea rows={2} maxLength={4000} value={resolution} onChange={(event) => setResolution(event.target.value)} />
            </label>
            <label className="field">
              <span>验证结果</span>
              <textarea rows={2} maxLength={4000} value={verification} onChange={(event) => setVerification(event.target.value)} />
            </label>
            <button type="button" className="btn primary sm" disabled={!dirty || busy} onClick={() => void onTriage(item.feedback_id, {
              status, priority, assigned_to: assignedTo || null, triage_notes: notes || null,
              root_cause: rootCause || null, resolution: resolution || null,
              verification: verification || null, fix_version: fixVersion || null,
            })}>
              {busy ? '保存中…' : '保存分诊'}
            </button>
          </section>
        )}
      </div>
    </details>
  );
}

function FeedbackText({ label, value }: { label: string; value: string | null }) {
  if (!value?.trim()) return null;
  return <div className="feedback-text"><strong>{label}</strong><p>{value}</p></div>;
}

export default function FeedbackPage() {
  const { can } = useAuth();
  const isAdmin = can('user:read');
  const canManage = can('user:write');
  const [tab, setTab] = useState<FeedbackTab>('submit');
  const [draft, setDraft] = useState(INITIAL_DRAFT);
  const [mine, setMine] = useState<SystemFeedbackVo[]>([]);
  const [managed, setManaged] = useState<SystemFeedbackVo[]>([]);
  const [total, setTotal] = useState(0);
  const [statusFilter, setStatusFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const refresh = async () => {
    setLoading(true);
    setError('');
    try {
      const mineResult = await api.systemFeedback.mine();
      setMine(mineResult);
      if (isAdmin) {
        const adminResult = await api.systemFeedback.admin({
          status: statusFilter || undefined,
          category: categoryFilter || undefined,
          limit: 100,
        });
        setManaged(adminResult.items);
        setTotal(adminResult.total);
      }
    } catch (requestError) {
      setError(errorText(requestError));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void refresh(); }, [isAdmin, statusFilter, categoryFilter]);

  const setField = <K extends keyof FeedbackDraft>(key: K, value: FeedbackDraft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await api.systemFeedback.create({ ...draft, route_key: currentRouteKey() });
      setDraft(INITIAL_DRAFT);
      setMessage('反馈已提交。你可以在「我的反馈」查看进度。');
      setTab('mine');
      await refresh();
    } catch (requestError) {
      setError(errorText(requestError));
    } finally {
      setBusy(false);
    }
  };

  const triage = async (id: string, patch: Parameters<typeof api.systemFeedback.updateTriage>[1]) => {
    setBusyId(id);
    setError('');
    setMessage('');
    try {
      await api.systemFeedback.updateTriage(id, patch);
      setMessage('分诊信息已保存。');
      await refresh();
    } catch (requestError) {
      setError(errorText(requestError));
    } finally {
      setBusyId('');
    }
  };

  const exportForAgent = async (id: string, format: 'markdown' | 'json') => {
    setBusyId(id);
    setError('');
    setMessage('');
    try {
      const result = await api.systemFeedback.agentExport(id, format);
      const blob = new Blob([result.content], { type: result.content_type });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = result.filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      setMessage(`已导出 ${result.filename}；导出内容已排除提交人身份并清理常见凭据格式。`);
    } catch (requestError) {
      setError(errorText(requestError));
    } finally {
      setBusyId('');
    }
  };

  const visibleItems = useMemo(() => (tab === 'manage' ? managed : mine), [tab, managed, mine]);
  const selectedTab = (next: FeedbackTab) => {
    setError('');
    setMessage('');
    setTab(next);
  };

  return (
    <div className="feedback-page">
      <header className="feedback-header">
        <div>
          <p className="eyebrow">问题分析与改进闭环</p>
          <h1>问题反馈</h1>
          <p className="muted">提交 Bug、功能建议或使用问题；每条反馈都可导出为 Agent 可处理的结构化任务包。</p>
        </div>
      </header>

      <div className="feedback-tabs" role="tablist" aria-label="问题反馈">
        <button type="button" role="tab" aria-selected={tab === 'submit'} className={tab === 'submit' ? 'active' : ''} onClick={() => selectedTab('submit')}>
          提交反馈
        </button>
        <button type="button" role="tab" aria-selected={tab === 'mine'} className={tab === 'mine' ? 'active' : ''} onClick={() => selectedTab('mine')}>
          我的反馈
        </button>
        {isAdmin && (
          <button type="button" role="tab" aria-selected={tab === 'manage'} className={tab === 'manage' ? 'active' : ''} onClick={() => selectedTab('manage')}>
            管理分诊{total > 0 ? ` (${total})` : ''}
          </button>
        )}
      </div>

      {error && <div className="alert error" role="alert">{error}</div>}
      {message && <div className="alert success" role="status">{message}</div>}

      {tab === 'submit' ? (
        <form className="card feedback-submit" onSubmit={(event) => void submit(event)}>
          <div className="feedback-form-grid">
            <label className="field">
              <span>反馈类型</span>
              <SelectMenu ariaLabel="反馈类型" value={draft.category}
                options={CATEGORIES}
                onChange={(value) => setField('category', value as FeedbackDraft['category'])}
                triggerStyle={{ width: '100%' }} />
            </label>
            <label className="field">
              <span>所属模块</span>
              <SelectMenu ariaLabel="所属模块" value={draft.area}
                options={AREAS}
                onChange={(value) => setField('area', value as FeedbackDraft['area'])}
                triggerStyle={{ width: '100%' }} />
            </label>
            <label className="field">
              <span>影响程度</span>
              <SelectMenu ariaLabel="影响程度" value={draft.impact}
                options={IMPACTS}
                onChange={(value) => setField('impact', value as FeedbackDraft['impact'])}
                triggerStyle={{ width: '100%' }} />
            </label>
            <label className="field">
              <span>发生频率</span>
              <SelectMenu ariaLabel="发生频率" value={draft.frequency}
                options={FREQUENCIES}
                onChange={(value) => setField('frequency', value as FeedbackDraft['frequency'])}
                triggerStyle={{ width: '100%' }} />
            </label>
          </div>
          <label className="field">
            <span>标题 <b aria-hidden="true">*</b></span>
            <input required minLength={3} maxLength={160} value={draft.title}
              onChange={(event) => setField('title', event.target.value)} placeholder="用一句话概括问题或建议" />
          </label>
          <label className="field">
            <span>问题 / 建议描述 <b aria-hidden="true">*</b></span>
            <textarea required minLength={5} maxLength={4000} rows={4} value={draft.description}
              onChange={(event) => setField('description', event.target.value)}
              placeholder="说明发生了什么、影响谁，以及希望系统如何改进。" />
          </label>
          <label className="field">
            <span>复现步骤</span>
            <textarea maxLength={4000} rows={3} value={draft.reproduction_steps}
              onChange={(event) => setField('reproduction_steps', event.target.value)}
              placeholder={'1. 打开哪个页面\n2. 执行什么操作\n3. 出现什么结果'} />
          </label>
          <div className="feedback-form-grid">
            <label className="field">
              <span>预期行为</span>
              <textarea maxLength={2000} rows={3} value={draft.expected_behavior}
                onChange={(event) => setField('expected_behavior', event.target.value)} />
            </label>
            <label className="field">
              <span>实际行为</span>
              <textarea maxLength={2000} rows={3} value={draft.actual_behavior}
                onChange={(event) => setField('actual_behavior', event.target.value)} />
            </label>
          </div>
          <p className="feedback-privacy">
            页面和浏览器信息会自动记录用于复现。首版不上传附件；请勿填写密码、Token、数据库连接信息或个人敏感数据，系统会在保存及导出时清理常见凭据格式。
          </p>
          <div className="feedback-submit-actions">
            <button type="submit" className="btn primary" disabled={busy}>
              {busy ? '提交中…' : '提交问题反馈'}
            </button>
          </div>
        </form>
      ) : (
        <section className="card feedback-list">
          <div className="feedback-list-heading">
            <div>
              <h2>{tab === 'manage' ? '反馈管理与分诊' : '我的反馈'}</h2>
              <p className="muted">
                {tab === 'manage' ? `本租户匹配 ${total} 条，最多显示 100 条。` : '仅显示当前账号提交的反馈。'}
              </p>
            </div>
            {tab === 'manage' && (
              <div className="feedback-filters">
                <label>
                  <span className="sr-only">按状态筛选</span>
                  <SelectMenu ariaLabel="按状态筛选" value={statusFilter}
                    options={[{ value: '', label: '全部状态' }, ...STATUSES.map(([value, label]) => ({ value, label }))]}
                    onChange={setStatusFilter}
                    triggerStyle={{ width: '100%' }} />
                </label>
                <label>
                  <span className="sr-only">按类型筛选</span>
                  <SelectMenu ariaLabel="按类型筛选" value={categoryFilter}
                    options={[{ value: '', label: '全部类型' }, ...CATEGORIES]}
                    onChange={setCategoryFilter}
                    triggerStyle={{ width: '100%' }} />
                </label>
              </div>
            )}
          </div>
          {loading ? (
            <p className="muted">正在加载反馈…</p>
          ) : visibleItems.length === 0 ? (
            <div className="feedback-empty">
              <strong>{tab === 'manage' ? '没有符合条件的反馈' : '还没有提交反馈'}</strong>
              {tab === 'mine' && <button className="btn sm" type="button" onClick={() => selectedTab('submit')}>提交第一条反馈</button>}
            </div>
          ) : (
            <div className="feedback-cards">
              {visibleItems.map((item) => (
                <FeedbackCard key={item.feedback_id} item={item} admin={tab === 'manage'} canManage={canManage}
                  busy={busyId === item.feedback_id} onTriage={triage} onExport={exportForAgent} />
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
