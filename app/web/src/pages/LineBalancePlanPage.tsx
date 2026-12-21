import {
  useCallback, useEffect, useMemo, useRef, useState,
  type FormEvent, type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  api,
  ApiError,
  type LineBalanceAiProposalResult,
  type LineBalancePlanAnalysis,
  type LineBalancePlanBundle,
  type LineBalancePlanItem,
  type LineBalancePlanItemRemovalLog,
  type LineBalancePlanOperator,
  type LineBalancePlanRecord,
  type LineBalancePlanStation,
} from '../api';
import { useAuth } from '../auth';
import LineBalancePlanCharts, {
  PlanWctTimelineAxis,
  PlanWctTimelineCell,
} from '../components/LineBalancePlanCharts';
import LineBalanceAiProposalPanel from '../components/LineBalanceAiProposalPanel';
import AssignmentColumnFilter, { type AssignmentFilterOption } from '../components/AssignmentColumnFilter';
import SelectMenu from '../components/SelectMenu';
import {
  assignPlanItemsToOperator,
  filterPlanAssignmentRows,
  formatPlanTime,
  groupParallelMachineItems,
  groupPlanIssues,
  isOperatorAssignablePlanItem,
  movePlanItemWithinOperator,
  normalizePlanCode,
  planStationCtByItemKey,
  planCodeRowBackgrounds,
  planWctTimeCells,
} from '../line-balance-plan-utils';
import '../styles/line-balance-plan.css';

interface Props {
  taskId: string;
  initialPlanId?: string;
}

interface DraftPlanItem extends LineBalancePlanItem {
  client_key: string;
}

interface PendingPlanRemoval {
  item: DraftPlanItem;
  reason: string;
  index: number;
}

function toggleFilterValue(current: ReadonlySet<string>, value: string, checked: boolean): Set<string> {
  const next = new Set(current);
  if (checked) next.add(value);
  else next.delete(value);
  return next;
}

const STATUS_LABEL: Record<LineBalancePlanRecord['status'], string> = {
  draft: '草稿',
  in_review: '待负责人审批',
  published: '已发布',
  superseded: '已被新版本替代',
};

const STATUS_CLASS: Record<LineBalancePlanRecord['status'], string> = {
  draft: 'lbp-status-draft',
  in_review: 'lbp-status-in_review',
  published: 'lbp-status-published',
  superseded: 'lbp-status-superseded',
};

const TIME_COLUMNS: { key: NonNullable<LineBalancePlanItem['time_category']>; label: string; shortLabel: string }[] = [
  { key: 'work', label: 'Work time', shortLabel: 'Work' },
  { key: 'machine', label: 'Machine time', shortLabel: 'Machine' },
  { key: 'walk', label: 'Walk time', shortLabel: 'Walk' },
  { key: 'wait', label: 'Wait time', shortLabel: 'Wait' },
];

const WCT_CATEGORY_ORDER: Record<NonNullable<LineBalancePlanItem['time_category']>, number> = {
  work: 0,
  walk: 0,
  wait: 0,
  machine: 1,
};

const WORKSPACE_TABS = [
  { id: 'assignment', label: '作业分配' },
  { id: 'balance', label: '工位与平衡' },
] as const;

type WorkspaceTab = typeof WORKSPACE_TABS[number]['id'];

const readError = (error: unknown) =>
  error instanceof ApiError ? error.message : error instanceof Error ? error.message : String(error);

const localKey = () => globalThis.crypto?.randomUUID?.() ?? `draft-${Date.now()}-${Math.random().toString(16).slice(2)}`;

function toDraftItem(item: LineBalancePlanItem): DraftPlanItem {
  return { ...item, client_key: item.item_id ?? localKey() };
}

function createDraftItem(stations: LineBalancePlanStation[], operators: LineBalancePlanOperator[], items: DraftPlanItem[]): DraftPlanItem {
  const station = stations.find((row) => row.operation_mode !== 'machine_only') ?? stations[0];
  const machineOnly = station?.operation_mode === 'machine_only';
  return {
    client_key: localKey(),
    source_element_id: null,
    source_segment_id: null,
    source_seq: null,
    description: '新增计划作业',
    station_id: station?.station_id ?? '',
    station_operation_mode: station?.operation_mode ?? 'person_only',
    source_actor_kind: machineOnly ? 'machine' : null,
    op_code: machineOnly ? '' : operators[0]?.op_code ?? '',
    time_category: machineOnly ? 'machine' : 'work',
    standard_time_s: 0,
    activity_kind: 'cycle',
    frequency_qty: 1,
    frequency_unit: 'piece',
    station_order: Math.max(0, ...items.map((item) => Number(item.station_order))) + 1,
    op_order: Math.max(0, ...items.map((item) => Number(item.op_order))) + 1,
    parallel_group: null,
    wait_mode: null,
    walk_from_station_id: null,
    walk_to_station_id: null,
    operator_required: false,
  };
}

function PlanCharts({ bundle, analysis, items }: {
  bundle: LineBalancePlanBundle;
  analysis: LineBalancePlanAnalysis;
  items: LineBalancePlanItem[];
}) {
  return (
    <section className="lbp-section">
      <div className="lbp-section-heading">
        <div>
          <h2>方案计算结果</h2>
          <p>瓶颈按工位经过时间与 OP 人员负荷的最大值确定。</p>
        </div>
      </div>
      <LineBalancePlanCharts
        analysis={analysis}
        items={items}
        stations={bundle.stations}
        headingLevel={3}
        includeTimeline={false}
      />
    </section>
  );
}

export default function LineBalancePlanPage({ taskId, initialPlanId }: Props) {
  const { can } = useAuth();
  const canWrite = can('element:write');
  const [taskName, setTaskName] = useState('');
  const [plans, setPlans] = useState<LineBalancePlanRecord[]>([]);
  const [bundle, setBundle] = useState<LineBalancePlanBundle | null>(null);
  const [operators, setOperators] = useState<LineBalancePlanOperator[]>([]);
  const [items, setItems] = useState<DraftPlanItem[]>([]);
  const [machineTimeEdit, setMachineTimeEdit] = useState<{ clientKey: string; value: string } | null>(null);
  const [planName, setPlanName] = useState('');
  const [takt, setTakt] = useState<number | null>(null);
  const [reviewNote, setReviewNote] = useState('');
  const [previewAnalysis, setPreviewAnalysis] = useState<LineBalancePlanAnalysis | null>(null);
  const [previewSourceIsCurrent, setPreviewSourceIsCurrent] = useState<boolean | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [draftTouched, setDraftTouched] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('assignment');
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const selectAllItemsRef = useRef<HTMLInputElement>(null);
  const [selectedItemKeys, setSelectedItemKeys] = useState<Set<string>>(new Set());
  const [selectedCodeFilters, setSelectedCodeFilters] = useState<Set<string>>(new Set());
  const [selectedStationFilters, setSelectedStationFilters] = useState<Set<string>>(new Set());
  const sequenceRef = useRef(0);
  const deleteDialogRef = useRef<HTMLDialogElement>(null);
  const removeItemDialogRef = useRef<HTMLDialogElement>(null);
  const removalHistoryDialogRef = useRef<HTMLDialogElement>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [pendingRemovals, setPendingRemovals] = useState<PendingPlanRemoval[]>([]);
  const [removeTargetKey, setRemoveTargetKey] = useState<string | null>(null);
  const [removalReason, setRemovalReason] = useState('');
  const [removalHistory, setRemovalHistory] = useState<LineBalancePlanItemRemovalLog[]>([]);
  const [removalHistoryQuery, setRemovalHistoryQuery] = useState('');
  const [removalHistoryBusy, setRemovalHistoryBusy] = useState(false);
  const [removalHistoryError, setRemovalHistoryError] = useState<string | null>(null);
  const [removalHistoryPage, setRemovalHistoryPage] = useState(1);
  const [removalHistoryTotal, setRemovalHistoryTotal] = useState(0);
  const [aiResult, setAiResult] = useState<LineBalanceAiProposalResult | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  const installBundle = useCallback((next: LineBalancePlanBundle) => {
    setBundle(next);
    setOperators(next.operators.map((row) => ({ ...row })));
    setItems(next.items.map(toDraftItem));
    setSelectedItemKeys(new Set());
    setSelectedCodeFilters(new Set());
    setSelectedStationFilters(new Set());
    setPlanName(next.plan.plan_name);
    setTakt(next.plan.takt_s === null ? null : Number(next.plan.takt_s));
    setReviewNote(next.plan.review_note ?? '');
    setPreviewAnalysis(null);
    setPreviewSourceIsCurrent(null);
    setPreviewBusy(false);
    setDraftTouched(false);
    setPendingRemovals([]);
    setRemoveTargetKey(null);
    setRemovalReason('');
    setActiveTab('assignment');
    setAiResult(null);
    setAiError(null);
    setAiBusy(false);
  }, []);

  const refreshPlans = useCallback(async (selectPlanId?: string) => {
    const result = await api.lineBalancePlans(taskId);
    setPlans(result.items);
    const selected = result.items.find((row) => row.plan_id === selectPlanId)
      ?? result.items.find((row) => row.status === 'draft')
      ?? result.items.find((row) => row.status === 'published')
      ?? result.items[0];
    if (selected) {
      installBundle(await api.lineBalancePlan(taskId, selected.plan_id));
    } else {
      setBundle(null);
      setOperators([]);
      setItems([]);
      setSelectedItemKeys(new Set());
    }
  }, [installBundle, taskId]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    Promise.all([api.taskDetail(taskId), api.lineBalancePlans(taskId)])
      .then(async ([task, result]) => {
        if (!alive) return;
        setTaskName(`${task.task_no} · ${task.name}`);
        setPlans(result.items);
        const selected = result.items.find((row) => row.plan_id === initialPlanId)
          ?? result.items.find((row) => row.status === 'draft')
          ?? result.items.find((row) => row.status === 'published')
          ?? result.items[0];
        if (selected) {
          const next = await api.lineBalancePlan(taskId, selected.plan_id);
          if (alive) installBundle(next);
        } else {
          setBundle(null);
          setOperators([]);
          setItems([]);
          setSelectedItemKeys(new Set());
        }
      })
      .catch((cause: unknown) => { if (alive) setError(readError(cause)); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [initialPlanId, installBundle, taskId]);

  const selectedPlanId = bundle?.plan.plan_id ?? '';
  const canEdit = Boolean(bundle?.can_edit && bundle.plan.status === 'draft' && canWrite);
  const stationOptions = useMemo(() => bundle?.stations ?? [], [bundle?.stations]);
  const hasOperatorStations = stationOptions.some((station) => station.operation_mode !== 'machine_only');
  const stationById = useMemo(
    () => new Map(stationOptions.map((station) => [station.station_id, station])),
    [stationOptions],
  );
  const stationCodeById = useMemo(
    () => new Map(stationOptions.map((station) => [station.station_id, station.station_code])),
    [stationOptions],
  );
  const operatorOptions = useMemo(
    () => [...operators].sort((a, b) => a.seq_no - b.seq_no),
    [operators],
  );
  const orderedItems = useMemo(() => {
    const sequenceByCode = new Map(operatorOptions.map((operator) => [operator.op_code, operator.seq_no]));
    return items.map((item, index) => ({ item, index })).sort((a, b) => {
      const operatorOrder = (sequenceByCode.get(a.item.op_code) ?? Number.MAX_SAFE_INTEGER)
        - (sequenceByCode.get(b.item.op_code) ?? Number.MAX_SAFE_INTEGER);
      return operatorOrder
        || Number(a.item.op_order) - Number(b.item.op_order)
        || Number(a.item.station_order) - Number(b.item.station_order)
        || WCT_CATEGORY_ORDER[a.item.time_category ?? 'work'] - WCT_CATEGORY_ORDER[b.item.time_category ?? 'work']
        || a.index - b.index;
    });
  }, [items, operatorOptions]);
  const operatorAssignableItems = items.filter(isOperatorAssignablePlanItem);
  const selectedItemCount = operatorAssignableItems.filter((item) => selectedItemKeys.has(item.client_key)).length;

  useEffect(() => {
    if (selectAllItemsRef.current) {
      selectAllItemsRef.current.indeterminate = selectedItemCount > 0
        && selectedItemCount < operatorAssignableItems.length;
    }
  }, [operatorAssignableItems.length, selectedItemCount]);

  const handleTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % WORKSPACE_TABS.length;
    if (event.key === 'ArrowLeft') nextIndex = (currentIndex + WORKSPACE_TABS.length - 1) % WORKSPACE_TABS.length;
    if (event.key === 'Home') nextIndex = 0;
    if (event.key === 'End') nextIndex = WORKSPACE_TABS.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    setActiveTab(WORKSPACE_TABS[nextIndex].id);
    tabRefs.current[nextIndex]?.focus();
  };

  const updateItem = (key: string, patch: Partial<DraftPlanItem>) => {
    const currentItem = items.find((item) => item.client_key === key);
    if (!currentItem) return;
    const nextStation = stationById.get(patch.station_id ?? currentItem.station_id);
    const nextCategory = patch.time_category ?? currentItem.time_category;
    if (nextStation?.operation_mode === 'machine_only' && nextCategory !== 'machine') {
      setError('纯设备工位只能包含 Machine 作业；请先选择人机联合或纯人工工位。');
      return;
    }
    const normalizedPatch: Partial<DraftPlanItem> = {
      ...patch,
      station_operation_mode: nextStation?.operation_mode ?? 'person_only',
      ...(nextStation?.operation_mode === 'machine_only'
        ? { op_code: '', operator_required: false, source_actor_kind: 'machine' }
        : {}),
    };
    setError(null);
    setDraftTouched(true);
    setPreviewAnalysis(null);
    setItems((current) => current.map((item) => item.client_key === key
      ? { ...item, ...normalizedPatch }
      : item));
    if (nextStation?.operation_mode === 'machine_only') {
      setSelectedItemKeys((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  };

  const addItem = () => {
    setError(null);
    setDraftTouched(true);
    setPreviewAnalysis(null);
    setItems((current) => [...current, createDraftItem(stationOptions, operatorOptions, current)]);
  };

  const removeItem = (key: string, reason: string) => {
    const index = items.findIndex((row) => row.client_key === key);
    const removedItem = items[index];
    if (!removedItem) return;
    setError(null);
    setPendingRemovals((current) => [...current, { item: removedItem, reason: reason.trim(), index }]);
    setSelectedItemKeys((current) => {
      const next = new Set(current);
      next.delete(key);
      return next;
    });
    setDraftTouched(true);
    setPreviewAnalysis(null);
    setItems((current) => current.filter((row) => row.client_key !== key));
  };

  const undoLastRemoval = () => {
    const last = pendingRemovals[pendingRemovals.length - 1];
    if (!last) return;
    setPendingRemovals((current) => current.slice(0, -1));
    setItems((current) => {
      if (current.some((item) => item.client_key === last.item.client_key)) return current;
      const next = [...current];
      next.splice(Math.min(last.index, next.length), 0, last.item);
      return next;
    });
    setDraftTouched(true);
    setPreviewAnalysis(null);
    setMessage('已撤销最近一次移除。');
  };

  const reorderPlanItem = (key: string, direction: -1 | 1) => {
    const next = movePlanItemWithinOperator(items, key, direction);
    if (next.every((item, index) => item.op_order === items[index]?.op_order)) return;
    setItems(next);
    setDraftTouched(true);
    setPreviewAnalysis(null);
    setMessage('作业顺序已调整，负荷预览正在重算。');
  };

  const openRemoveItemDialog = (key: string) => {
    setRemoveTargetKey(key);
    setRemovalReason('');
    removeItemDialogRef.current?.showModal();
  };

  const confirmRemoveItem = (event: FormEvent) => {
    event.preventDefault();
    const reason = removalReason.trim();
    if (reason.length < 2 || !removeTargetKey) return;
    removeItem(removeTargetKey, reason);
    removeItemDialogRef.current?.close();
    setRemoveTargetKey(null);
    setRemovalReason('');
  };

  const loadRemovalHistory = async (query = '', page = 1, append = false) => {
    if (!bundle || removalHistoryBusy) return;
    setRemovalHistoryBusy(true);
    setRemovalHistoryError(null);
    try {
      const result = await api.lineBalancePlanItemRemovals(taskId, bundle.plan.plan_id, query, page);
      setRemovalHistory((current) => append ? [...current, ...result.items] : result.items);
      setRemovalHistoryPage(result.page);
      setRemovalHistoryTotal(result.total);
    } catch (cause) {
      setRemovalHistoryError(readError(cause));
    } finally {
      setRemovalHistoryBusy(false);
    }
  };

  const openRemovalHistory = () => {
    setRemovalHistoryQuery('');
    setRemovalHistory([]);
    setRemovalHistoryError(null);
    setRemovalHistoryPage(1);
    setRemovalHistoryTotal(0);
    removalHistoryDialogRef.current?.showModal();
    void loadRemovalHistory('', 1);
  };

  const assignToOperator = (opCode: string) => {
    const result = assignPlanItemsToOperator(
      orderedItems.map(({ item }) => item),
      opCode,
      selectedItemKeys,
    );
    if (result.assignedKeys.length === 0) return;
    setError(null);
    setMessage(`已将 ${result.assignedKeys.length} 项作业分配给 ${opCode}。`);
    setDraftTouched(true);
    setPreviewAnalysis(null);
    setItems(result.items);
    setSelectedItemKeys(new Set());
  };

  const assignmentTargetCount = (opCode: string) => assignmentDisplayRows.filter(({ item, machineItem }) => {
    const rowItems = [item, ...(machineItem ? [machineItem] : [])].filter(isOperatorAssignablePlanItem);
    const selected = selectedItemKeys.size > 0
      ? rowItems.some((rowItem) => selectedItemKeys.has(rowItem.client_key))
      : rowItems.some((rowItem) => !rowItem.op_code);
    return selected && rowItems.some((rowItem) => rowItem.op_code !== opCode);
  }).length;

  const updatePlanName = (value: string) => {
    setError(null);
    setDraftTouched(true);
    setPreviewAnalysis(null);
    setPlanName(value);
  };

  const updateTakt = (value: string) => {
    setError(null);
    setDraftTouched(true);
    setPreviewAnalysis(null);
    setTakt(value === '' ? null : Number(value));
  };

  const addOperator = () => {
    setError(null);
    setPreviewAnalysis(null);
    const nextNo = Math.max(0, ...operators.map((operator) => Number(operator.op_code.replace(/^OP/, '')))) + 1;
    const opCode = `OP${String(nextNo).padStart(2, '0')}`;
    setDraftTouched(true);
    setOperators((current) => [...current, {
      op_id: localKey(),
      op_code: opCode,
      seq_no: current.length + 1,
      label: null,
    }]);
  };

  const makePayload = useCallback((includeTemporaryIds: boolean) => ({
    plan_name: planName.trim(),
    takt_s: takt,
    operators: operators.map((operator) => ({
      op_code: operator.op_code.trim().toUpperCase(),
      seq_no: Number(operator.seq_no),
      label: operator.label?.trim() || null,
    })),
    items: items.map((item) => ({
      ...(includeTemporaryIds
        ? { item_id: item.item_id ?? item.client_key }
        : item.item_id && !item.source_derived ? { item_id: item.item_id } : {}),
      source_element_id: item.source_element_id,
      source_segment_id: item.source_segment_id,
      source_seq: item.source_seq,
      description: item.description,
      station_id: item.station_id,
      op_code: item.station_operation_mode === 'machine_only' ? '' : item.op_code,
      time_category: item.time_category,
      standard_time_s: Number(item.standard_time_s),
      activity_kind: item.activity_kind,
      frequency_qty: Number(item.frequency_qty),
      frequency_unit: item.frequency_unit,
      station_order: Number(item.station_order),
      op_order: Number(item.op_order),
      parallel_group: item.parallel_group?.trim() || null,
      wait_mode: item.wait_mode,
      walk_from_station_id: item.walk_from_station_id,
      walk_to_station_id: item.walk_to_station_id,
      operator_required: item.station_operation_mode === 'machine_only' ? false : Boolean(item.operator_required),
    })),
    removed_items: pendingRemovals.map(({ item, reason }) => {
      const station = stationById.get(item.station_id);
      return {
        item_id: item.item_id,
        source_element_id: item.source_element_id,
        source_segment_id: item.source_segment_id,
        source_seq: item.source_seq,
        description: item.description,
        station_id: item.station_id,
        station_code_snapshot: item.station_code_snapshot ?? station?.station_code ?? '',
        station_name_snapshot: item.station_name_snapshot ?? station?.station_name ?? '',
        op_code: item.op_code,
        time_category: item.time_category,
        standard_time_s: Number(item.standard_time_s),
        source_derived: item.source_derived === true,
        reason,
      };
    }),
  }), [items, operators, pendingRemovals, planName, stationById, takt]);

  useEffect(() => {
    if (!bundle || !canEdit || !draftTouched) return;
    let active = true;
    setPreviewBusy(true);
    const timer = window.setTimeout(() => {
      const payload = makePayload(true);
      api.previewLineBalancePlan(taskId, bundle.plan.plan_id, {
        takt_s: payload.takt_s,
        operators: payload.operators,
        items: payload.items,
      })
        .then((result) => {
          if (active) {
            setError(null);
            setPreviewAnalysis(result.analysis);
            setPreviewSourceIsCurrent(result.source_is_current);
          }
        })
        .catch((cause: unknown) => { if (active) setError(readError(cause)); })
        .finally(() => { if (active) setPreviewBusy(false); });
    }, 350);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [bundle, canEdit, draftTouched, makePayload, taskId]);

  const createPlan = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const next = await api.createLineBalancePlan(taskId);
      installBundle(next);
      await refreshPlans(next.plan.plan_id);
      setMessage('已从任务锁定版本创建方案副本。');
    } catch (cause) {
      setError(readError(cause));
    } finally {
      setBusy(false);
    }
  };

  const savePlan = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!bundle) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const next = await api.saveLineBalancePlan(taskId, bundle.plan.plan_id, makePayload(false));
      installBundle(next);
      await refreshPlans(next.plan.plan_id);
      setMessage('方案已保存，负荷与瓶颈已重新计算。');
    } catch (cause) {
      setError(readError(cause));
    } finally {
      setBusy(false);
    }
  };

  const runAction = async (action: 'submit' | 'publish' | 'reject' | 'clone') => {
    if (!bundle) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const next = action === 'submit'
        ? await api.submitLineBalancePlan(taskId, bundle.plan.plan_id)
        : action === 'publish'
          ? await api.publishLineBalancePlan(taskId, bundle.plan.plan_id)
          : action === 'reject'
            ? await api.rejectLineBalancePlan(taskId, bundle.plan.plan_id, reviewNote)
            : await api.cloneLineBalancePlan(taskId, bundle.plan.plan_id);
      installBundle(next);
      await refreshPlans(next.plan.plan_id);
      setMessage(action === 'submit' ? '方案已送交任务负责人审批。'
        : action === 'publish' ? '方案已发布并设为任务默认规划视图。'
          : action === 'reject' ? '方案已退回草稿，请按意见修改。'
            : '已复制为新的草稿方案。');
    } catch (cause) {
      setError(readError(cause));
    } finally {
      setBusy(false);
    }
  };

  const generateAiProposal = async () => {
    if (!bundle) return;
    setAiBusy(true);
    setAiError(null);
    setMessage(null);
    try {
      const result = await api.aiProposeLineBalancePlan(taskId, bundle.plan.plan_id, {
        apply: false,
        baseline_version_no: Number(bundle.plan.version_no),
      });
      setAiResult(result);
      setMessage(result.accepted ? 'AI 提案已生成，请评审后决定是否采纳。' : 'AI 提案未通过校验，已按规则拒绝并留痕。');
    } catch (cause) {
      setAiResult(null);
      setAiError(readError(cause));
    } finally {
      setAiBusy(false);
    }
  };

  const acceptAiProposal = async () => {
    if (!bundle || !aiResult?.proposal) return;
    setAiBusy(true);
    setAiError(null);
    setMessage(null);
    try {
      const result = await api.aiProposeLineBalancePlan(taskId, bundle.plan.plan_id, {
        apply: true,
        proposal: aiResult.proposal,
        proposal_hash: aiResult.proposal_hash,
        baseline_version_no: Number(bundle.plan.version_no),
      });
      if (!result.applied || !result.plan_id) {
        setAiResult(result);
        setMessage(result.accepted ? '提案已记录，但未生成草稿。' : '提案未通过校验，已按规则拒绝并留痕。');
        return;
      }
      const next = await api.lineBalancePlan(taskId, result.plan_id);
      installBundle(next);
      await refreshPlans(result.plan_id);
      setMessage(`已按 AI 提案生成 v${next.plan.version_no} 草稿「${next.plan.plan_name}」，可在上方版本链查看来源。`);
    } catch (cause) {
      setAiError(readError(cause));
    } finally {
      setAiBusy(false);
    }
  };

  const discardAiProposal = async (reason: string) => {
    if (!bundle || !aiResult?.proposal) return;
    setAiBusy(true);
    setAiError(null);
    setMessage(null);
    try {
      await api.aiProposeLineBalancePlan(taskId, bundle.plan.plan_id, {
        discard: true,
        discard_reason: reason.trim() || undefined,
        proposal: aiResult.proposal,
        proposal_hash: aiResult.proposal_hash,
        baseline_version_no: Number(bundle.plan.version_no),
      });
      setAiResult(null);
      setMessage('已丢弃该 AI 提案，决定与原因已写入审计。');
    } catch (cause) {
      setAiError(readError(cause));
    } finally {
      setAiBusy(false);
    }
  };

  const deletePlan = async () => {
    if (!bundle) return;
    setBusy(true);
    setDeleteError(null);
    setError(null);
    setMessage(null);
    try {
      await api.deleteLineBalancePlan(taskId, bundle.plan.plan_id);
      deleteDialogRef.current?.close();
      setPlans((current) => current.filter((plan) => plan.plan_id !== bundle.plan.plan_id));
      setBundle(null);
      setItems([]);
      setOperators([]);
      setMessage('草稿方案已删除。');
      try {
        await refreshPlans();
      } catch (cause) {
        setError(readError(cause));
      }
    } catch (cause) {
      setDeleteError(readError(cause));
    } finally {
      setBusy(false);
    }
  };

  const openDeleteDialog = () => {
    setDeleteError(null);
    deleteDialogRef.current?.showModal();
  };

  const copyItem = (source: DraftPlanItem) => {
    setError(null);
    setDraftTouched(true);
    setPreviewAnalysis(null);
    const duplicate = { ...source, item_id: undefined, client_key: localKey(), description: `${source.description}（拆分）`, standard_time_s: 0 };
    setItems((current) => {
      const index = current.findIndex((item) => item.client_key === source.client_key);
      const next = [...current];
      next.splice(index + 1, 0, duplicate);
      return next;
    });
  };

  const activeAnalysis = previewAnalysis ?? bundle?.analysis;
  const assignmentAnalysis = draftTouched ? previewAnalysis : bundle?.analysis;
  const wctAnalysis = draftTouched && !previewAnalysis ? null : activeAnalysis ?? null;
  const wctElapsedSeconds = wctAnalysis?.timeline.length ? wctAnalysis.elapsed_s : null;
  const wctTimelineById = useMemo(
    () => new Map((wctAnalysis?.timeline ?? []).map((timed) => [timed.item_id, timed])),
    [wctAnalysis],
  );
  const assignmentDisplayRows = useMemo(
    () => groupParallelMachineItems(orderedItems, wctAnalysis ? wctTimelineById : undefined),
    [orderedItems, wctAnalysis, wctTimelineById],
  );
  const codeFilterOptions = useMemo(() => {
    const options = new Map<string, string>();
    for (const { item } of assignmentDisplayRows) {
      const code = stationCodeById.get(item.station_id) ?? item.station_code_snapshot ?? '';
      const value = normalizePlanCode(code);
      if (value && !options.has(value)) options.set(value, code.trim());
    }
    return [...options].map(([value, label]) => ({ value, label }));
  }, [assignmentDisplayRows, stationCodeById]);
  const stationFilterOptions = useMemo(() => {
    const options = new Map<string, string>();
    for (const { item } of assignmentDisplayRows) {
      const station = stationById.get(item.station_id);
      if (station && !options.has(item.station_id)) {
        options.set(item.station_id, `${station.station_code} · ${station.station_name}`);
      }
    }
    return [...options].map(([value, label]) => ({ value, label }));
  }, [assignmentDisplayRows, stationById]);
  const visibleAssignmentDisplayRows = useMemo(
    () => filterPlanAssignmentRows(
      assignmentDisplayRows,
      selectedCodeFilters,
      selectedStationFilters,
      stationCodeById,
    ),
    [assignmentDisplayRows, selectedCodeFilters, selectedStationFilters, stationCodeById],
  );
  const clearAssignmentFilters = () => {
    setSelectedCodeFilters(new Set());
    setSelectedStationFilters(new Set());
  };
  const toggleCodeFilter = (value: string, checked: boolean) => {
    setSelectedCodeFilters((current) => toggleFilterValue(current, value, checked));
  };
  const toggleStationFilter = (value: string, checked: boolean) => {
    setSelectedStationFilters((current) => toggleFilterValue(current, value, checked));
  };
  const codeRowBackgrounds = useMemo(
    () => planCodeRowBackgrounds(assignmentDisplayRows.map(({ item }) =>
      stationById.get(item.station_id)?.station_code ?? item.station_code_snapshot)),
    [assignmentDisplayRows, stationById],
  );
  const stationCtByItemKey = useMemo(
    () => planStationCtByItemKey(
      assignmentDisplayRows.map(({ item }) => ({ client_key: item.client_key, station_id: item.station_id })),
      assignmentAnalysis?.station_rows ?? [],
    ),
    [assignmentDisplayRows, assignmentAnalysis],
  );
  const sourceIsCurrent = previewSourceIsCurrent ?? bundle?.source_is_current ?? false;
  const validationIssues = draftTouched ? previewAnalysis?.issues ?? [] : bundle?.analysis.issues ?? [];
  const issueCount = validationIssues.length;
  const issueGroups = useMemo(() => groupPlanIssues(validationIssues), [validationIssues]);
  const validationItemCount = new Set(validationIssues.flatMap((issue) => issue.item_ids)).size;
  const submitDisabled = !bundle || draftTouched || !sourceIsCurrent || issueCount > 0;
  const chartItems = items.map((item) => ({ ...item, item_id: item.item_id ?? item.client_key }));
  const publishedPlans = plans.filter((row) => row.status === 'published');
  const assignmentCounts = new Map<string, number>();
  items.forEach((item) => assignmentCounts.set(item.op_code, (assignmentCounts.get(item.op_code) ?? 0) + 1));
  const operatorOrderBlocks = new Map<string, number[]>();
  orderedItems.forEach(({ item }) => {
    if (!item.op_code) return;
    const blocks = operatorOrderBlocks.get(item.op_code) ?? [];
    if (!blocks.includes(Number(item.op_order))) blocks.push(Number(item.op_order));
    operatorOrderBlocks.set(item.op_code, blocks);
  });
  const removeTarget = items.find((item) => item.client_key === removeTargetKey) ?? null;
  const removeTargetDisplay = assignmentDisplayRows.find(({ item }) => item.client_key === removeTargetKey);

  return (
    <main className="container lbp-page">
      <header className="lbp-page-head">
        <div>
          <p className="eyebrow">生产线规划</p>
          <h1>产线平衡规划</h1>
          <p className="lbp-task-name">{taskName || `任务 ${taskId}`}</p>
        </div>
        <div className="lbp-head-actions">
          <a className="btn ghost sm" href={`#/tasks/${encodeURIComponent(taskId)}`}>返回任务详情</a>
          {canWrite && (
            <button type="button" className="btn" disabled={busy || loading || pendingRemovals.length > 0} onClick={() => void createPlan()}>
              新建方案副本
            </button>
          )}
        </div>
      </header>

      {error && <div className="task-error" role="alert">{error}</div>}
      {message && <div className="task-message" role="status">{message}</div>}
      {loading ? (
        <div className="task-empty" role="status">正在加载任务方案…</div>
      ) : !bundle ? (
        <section className="lbp-empty">
          <h2>从任务锁定的动作分解开始规划</h2>
          <p>创建方案副本后，可独立调整 OP 分配、作业顺序和并行关系；不会改写实际动作分解。</p>
          {canWrite && (
            <button type="button" className="btn primary" disabled={busy} onClick={() => void createPlan()}>
              创建第一个方案
            </button>
          )}
        </section>
      ) : (
        <>
          <section className="lbp-plan-toolbar" aria-label="方案概况">
            <label className="lbp-control">
              <span>当前方案</span>
              <SelectMenu
                ariaLabel="当前方案"
                triggerClassName="lbp-select"
                value={selectedPlanId}
                disabled={busy || pendingRemovals.length > 0}
                options={plans.map((plan) => ({
                  value: plan.plan_id,
                  label: `${plan.plan_name} · v${plan.version_no} · ${STATUS_LABEL[plan.status]}`,
                }))}
                onChange={(nextId) => {
                  setError(null);
                  setBusy(true);
                  api.lineBalancePlan(taskId, nextId)
                    .then(installBundle)
                    .catch((cause: unknown) => setError(readError(cause)))
                    .finally(() => setBusy(false));
                }}
              />
            </label>
            <span className={`lbp-status ${STATUS_CLASS[bundle.plan.status]}`}>{STATUS_LABEL[bundle.plan.status]} · v{bundle.plan.version_no}</span>
            {bundle.can_edit && (
              <button type="button" className="btn ghost sm" disabled={busy || draftTouched} onClick={() => void runAction('clone')}>复制此方案</button>
            )}
            <button type="button" className="btn ghost sm" disabled={busy} onClick={openRemovalHistory}>删除记录</button>
            {canEdit && (
              <button type="button" className="btn danger sm" disabled={busy || pendingRemovals.length > 0} onClick={openDeleteDialog}>删除草稿</button>
            )}
          </section>

          <section className="lbp-metric-strip" aria-label="规划指标">
            <div><span>客户 Takt</span><strong>{activeAnalysis?.takt_s === null ? '待确认' : `${Number(activeAnalysis?.takt_s).toFixed(2)} s`}</strong></div>
            <div><span>全线瓶颈</span><strong>{Number(activeAnalysis?.line_bottleneck_s ?? 0).toFixed(2)} s</strong></div>
            <div><span>工位平衡率</span><strong>{Number(activeAnalysis?.station_balance_rate ?? 0).toFixed(1)}%</strong></div>
            <div title="平滑指数 SX = √Σ(工位最大 CT − 各工位 CT)²，基于工位 CT 计算，0 表示各工位负荷完全一致"><span>平滑指数 SX</span><strong>{Number(activeAnalysis?.smoothness_index ?? 0).toFixed(2)}</strong></div>
            <div><span>人员平衡率</span><strong>{Number(activeAnalysis?.operator_balance_rate ?? 0).toFixed(1)}%</strong></div>
            <div><span>瓶颈 / Takt</span><strong>{activeAnalysis?.takt_load_pct === null ? '—' : `${Number(activeAnalysis?.takt_load_pct ?? 0).toFixed(1)}%`}</strong></div>
          </section>

          {canEdit && (
            <LineBalanceAiProposalPanel
              result={aiResult}
              busy={aiBusy}
              error={aiError}
              disabled={draftTouched || pendingRemovals.length > 0 || busy}
              onGenerate={() => void generateAiProposal()}
              onAccept={() => void acceptAiProposal()}
              onDiscard={(reason) => void discardAiProposal(reason)}
              onClose={() => { setAiResult(null); setAiError(null); }}
            />
          )}

          {draftTouched && (
            <div className="lbp-preview-status" role="status">
              <span>
                {previewBusy ? '正在重算负荷与时间轴…'
                  : previewAnalysis
                    ? issueCount > 0 ? `预览已重算，${issueCount} 项校验未通过。` : '预览已按当前修改重算；保存后方可送审。'
                    : '等待重算当前修改…'}
              </span>
              {previewAnalysis && issueCount > 0 && (
                <button type="button" className="btn ghost sm" onClick={() => setActiveTab('assignment')}>查看校验</button>
              )}
            </div>
          )}
          {!sourceIsCurrent && (
            <div className="lbp-stale-warning" role="alert">
              任务锁定的动作分解已变化；当前方案仍可查看，但必须从最新任务数据新建副本后才能送审或发布。
              请点击「复制此方案」按最新单循环来源生成新版本（未手工改动的来源工时将按标准循环重新折算）。
            </div>
          )}
          {bundle.plan.review_note && (
            <div className="lbp-review-note"><strong>负责人意见：</strong>{bundle.plan.review_note}</div>
          )}

          <div className="lbp-tabs" role="tablist" aria-label="产线平衡规划工作区">
            {WORKSPACE_TABS.map((tab, index) => (
              <button
                type="button"
                role="tab"
                id={`lbp-tab-${tab.id}`}
                aria-selected={activeTab === tab.id}
                tabIndex={activeTab === tab.id ? 0 : -1}
                key={tab.id}
                ref={(element) => { tabRefs.current[index] = element; }}
                onClick={() => setActiveTab(tab.id)}
                onKeyDown={(event) => handleTabKeyDown(event, index)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <section
            id="lbp-panel-assignment"
            className="lbp-tabpanel"
            role="tabpanel"
            aria-labelledby="lbp-tab-assignment"
            hidden={activeTab !== 'assignment'}
            tabIndex={0}
          >
          {activeTab === 'assignment' && (
            <>
          {issueCount > 0 && (
            <section className="lbp-validation-summary" aria-labelledby="lbp-validation-title">
              <div>
                <h2 id="lbp-validation-title">送审校验</h2>
                <p>
                  {issueGroups.length} 类校验未通过
                  {validationItemCount > 0 ? `，涉及 ${validationItemCount} 项作业` : ''}；
                  请在本页完善。校验通过前不能送审。
                </p>
              </div>
              <details>
                <summary>查看问题分类</summary>
                <ul>
                  {issueGroups.map((group) => (
                    <li key={group.code}>
                      <span>{group.label}</span>
                      <strong>{group.count} 项</strong>
                    </li>
                  ))}
                </ul>
              </details>
            </section>
          )}
          {canEdit && (
            <form className="lbp-editor" aria-labelledby="lbp-editor-title" onSubmit={(event) => void savePlan(event)}>
              <header className="lbp-editor-top">
                <div className="lbp-editor-title">
                  <h2 id="lbp-editor-title">方案编辑</h2>
                  <p>每个作业只分配一个 OP；相同工位与 OP 顺序且填写并行组时按并行阶段计算。</p>
                </div>
                <button className="btn primary" type="submit" disabled={busy}>保存方案</button>
              </header>
              {pendingRemovals.length > 0 && (
                <div className="lbp-removal-notice" role="status">
                  <span>
                    已移除 {pendingRemovals.length} 项；保存后会记录原因。请先保存或撤销移除，再切换或删除方案；来源动作缺失可能使计划工时偏短。
                  </span>
                  <button type="button" className="btn ghost sm" onClick={undoLastRemoval}>撤销最近移除</button>
                </div>
              )}

              <div className="lbp-setup">
                <div className="lbp-plan-fields">
                  <label className="lbp-control">
                    <span>方案名称</span>
                    <input name="plan_name" value={planName} maxLength={128} required onChange={(event) => updatePlanName(event.target.value)} />
                  </label>
                  <label className="lbp-control">
                    <span>客户 Takt（秒）</span>
                    <input name="takt_s" type="number" min="0.01" step="0.01" inputMode="decimal"
                      value={takt ?? ''} onChange={(event) => updateTakt(event.target.value)} />
                  </label>
                  <p>标准时间按每件秒数；频次仅为作业属性，不重复折算。</p>
                </div>
                <div className="lbp-operator-row" role="group" aria-label="OP 人员角色：方案人员编号，不对应员工">
                  <span className="lbp-operator-label">OP 人员</span>
                  <ol className="lbp-operator-roster" aria-label="OP 角色列表">
                    {operatorOptions.map((operator) => {
                      const targetCount = assignmentTargetCount(operator.op_code);
                      return (
                        <li key={operator.op_id}>
                          <strong>{operator.op_code}</strong>
                          <span>{assignmentCounts.get(operator.op_code) ?? 0} 项</span>
                          <button
                            type="button"
                            className="btn ghost sm"
                            disabled={busy || targetCount === 0}
                            aria-label={`将 ${targetCount} 项作业分配给 ${operator.op_code}`}
                            onClick={() => assignToOperator(operator.op_code)}
                          >
                            {targetCount === 0 ? '无待分配' : selectedItemCount > 0 ? `分配所选 ${targetCount}` : `分配未分配 ${targetCount}`}
                          </button>
                        </li>
                      );
                    })}
                  </ol>
                  {operatorOptions.length === 0 && (
                    <span className="lbp-fieldset-hint">
                      {hasOperatorStations ? '尚未配置 OP，请先添加。' : '纯设备工位无需 OP。'}
                    </span>
                  )}
                  {hasOperatorStations && (
                    <button type="button" className="btn ghost sm" onClick={addOperator}>添加 OP</button>
                  )}
                </div>
                <p className="lbp-setup-hint">
                  人员作业可分配给 OP；纯设备工位仅计入工位 CT，不分配给任何 OP。
                </p>
              </div>

              <section className="lbp-section lbp-operations" aria-labelledby="lbp-operations-title">
                <div className="lbp-section-heading">
                  <div>
                    <h2 id="lbp-operations-title">计划作业分配</h2>
                    <p>时间类别按动作标准自动匹配；频次保留来源属性，不参与本方案计算；工位 CT 取当前分析中该工位的完整循环节拍（同一并行阶段取最大值，设备辅助时间不计入），与平衡图同源；草稿编辑后待预览完成再显示。</p>
                  </div>
                  <button type="button" className="btn ghost sm" onClick={addItem}>添加计划作业</button>
                </div>
                <ul className="lbp-wct-legend lbp-inline-wct-legend" aria-label="WCT 时间类别图例">
                  <li><span className="lbp-wct-swatch lbp-category-work" aria-hidden="true" />Work</li>
                  <li><span className="lbp-wct-swatch lbp-category-machine" aria-hidden="true" />Machine</li>
                  <li><span className="lbp-wct-swatch lbp-category-walk" aria-hidden="true" />Walk</li>
                  <li><span className="lbp-wct-swatch lbp-category-wait" aria-hidden="true" />Wait</li>
                </ul>
                <p id="lbp-edit-time-basis-note" className="lbp-time-basis-note">
                  Work / Walk / Wait 为含评比与宽放的人员标准工时；Machine 为设备区间实测时长，不含人员评比与宽放，起止重合时数值仍可能不同。
                </p>
                <div className="lbp-table-wrap lbp-edit-table-wrap" role="region" aria-label="计划作业编辑表格，可横向滚动" tabIndex={0}>
                  <table className="lbp-data-table lbp-edit-table lbp-wct-assignment-table" aria-describedby="lbp-edit-time-basis-note">
                    <caption>
                      计划作业分配与人员 / 设备 WCT（时间单位：秒/件）
                      <span className="lbp-assignment-row-count" aria-live="polite">
                        {visibleAssignmentDisplayRows.length === assignmentDisplayRows.length
                          ? ` · 共 ${assignmentDisplayRows.length} 项`
                          : ` · 显示 ${visibleAssignmentDisplayRows.length} / ${assignmentDisplayRows.length} 项`}
                      </span>
                    </caption>
                    <thead>
                      <tr>
                        <th className="lbp-selection-cell" scope="col">
                          <input
                            ref={selectAllItemsRef}
                            type="checkbox"
                            aria-label="选择全部计划作业"
                            checked={operatorAssignableItems.length > 0
                              && selectedItemCount === operatorAssignableItems.length}
                            onChange={(event) => setSelectedItemKeys(event.target.checked
                              ? new Set(operatorAssignableItems.map((item) => item.client_key))
                              : new Set())}
                          />
                        </th>
                        <th scope="col">OP</th>
                        <th scope="col">
                          <div className="lbp-assignment-column-heading">
                            <span>Code</span>
                            <AssignmentColumnFilter
                              id="lbp-edit-code-filter"
                              label="Code"
                              options={codeFilterOptions}
                              selectedValues={selectedCodeFilters}
                              onToggle={toggleCodeFilter}
                              onClear={() => setSelectedCodeFilters(new Set())}
                            />
                          </div>
                        </th>
                        <th scope="col">
                          <div className="lbp-assignment-column-heading">
                            <span>Station</span>
                            <AssignmentColumnFilter
                              id="lbp-edit-station-filter"
                              label="Station"
                              options={stationFilterOptions}
                              selectedValues={selectedStationFilters}
                              onToggle={toggleStationFilter}
                              onClear={() => setSelectedStationFilters(new Set())}
                            />
                          </div>
                        </th>
                        <th scope="col">Description</th>
                        {TIME_COLUMNS.map((column) => <th key={column.key} scope="col" aria-label={`${column.label}（秒/件）`}>{column.shortLabel}</th>)}
                        <th scope="col">工位 CT</th>
                        <th scope="col" className="lbp-wct-axis-cell">
                          人员 / 设备 WCT（秒）
                          <PlanWctTimelineAxis
                            elapsedSeconds={wctElapsedSeconds}
                            emptyLabel={draftTouched ? (previewBusy ? '预览计算中' : '等待预览') : '暂无可用排程'}
                          />
                        </th>
                        <th scope="col" className="lbp-actions-cell">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleAssignmentDisplayRows.length === 0 && assignmentDisplayRows.length > 0 && (
                        <tr className="lbp-filter-empty">
                          <td colSpan={TIME_COLUMNS.length + 8}>
                            当前筛选没有作业。
                            <button type="button" className="btn ghost sm" onClick={clearAssignmentFilters}>清除筛选</button>
                          </td>
                        </tr>
                      )}
                      {visibleAssignmentDisplayRows.map(({ item, index, machineItem }, displayIndex) => {
                        const station = stationById.get(item.station_id);
                        const code = stationCodeById.get(item.station_id) ?? item.station_code_snapshot ?? '';
                        const codeBackground = codeRowBackgrounds.get(normalizePlanCode(code)) ?? 'var(--card-solid)';
                        const wctTimes = planWctTimeCells(item, machineItem);
                        const timed = wctTimelineById.get(item.item_id ?? item.client_key);
                        const machineTimed = machineItem
                          ? wctTimelineById.get(machineItem.item_id ?? machineItem.client_key)
                          : undefined;
                        const rowKeys = [item, ...(machineItem ? [machineItem] : [])]
                          .filter(isOperatorAssignablePlanItem)
                          .map((rowItem) => rowItem.client_key);
                        const stationCt = stationCtByItemKey.get(item.client_key);
                        const orderBlocks = operatorOrderBlocks.get(item.op_code) ?? [];
                        const orderBlockIndex = orderBlocks.indexOf(Number(item.op_order));
                        const actionDrawerId = `lbp-item-action-drawer-${item.client_key}`;
                        const actionTriggerId = `${actionDrawerId}-trigger`;
                        return (
                          <tr
                            id={`lbp-item-${item.client_key}`}
                            key={item.client_key}
                            className={`lbp-code-color-row${displayIndex === 0
                              || visibleAssignmentDisplayRows[displayIndex - 1].item.op_code !== item.op_code
                              ? ' lbp-item-op-start'
                              : ''}`}
                            style={{ backgroundColor: codeBackground }}
                          >
                            <td className="lbp-selection-cell">
                              <input
                                type="checkbox"
                                aria-label={rowKeys.length > 0
                                  ? `选择第 ${index + 1} 项：${item.description}`
                                  : `第 ${index + 1} 项设备作业不分配 OP`}
                                checked={rowKeys.some((key) => selectedItemKeys.has(key))}
                                disabled={rowKeys.length === 0}
                                onChange={(event) => setSelectedItemKeys((current) => {
                                  const next = new Set(current);
                                  for (const key of rowKeys) {
                                    if (event.target.checked) next.add(key);
                                    else next.delete(key);
                                  }
                                  return next;
                                })}
                              />
                            </td>
                            <th scope="row">
                              {item.station_operation_mode === 'machine_only'
                                ? <span className="lbp-fieldset-hint" title="纯设备作业计入工位 CT，不计入 OP 人工负荷">设备 · 不分配 OP</span>
                                : (
                                  <SelectMenu
                                    ariaLabel={`第 ${index + 1} 项 OP`}
                                    triggerClassName="lbp-select"
                                    value={item.op_code}
                                    placeholder="选择 OP"
                                    options={[
                                      { value: '', label: '未分配' },
                                      ...operatorOptions.map((operator) => ({ value: operator.op_code, label: operator.op_code })),
                                    ]}
                                    onChange={(value) => updateItem(item.client_key, { op_code: value })}
                                  />
                                )}
                            </th>
                            <td className="lbp-code-cell">{code || '—'}</td>
                            <td>
                              <SelectMenu
                                ariaLabel={`第 ${index + 1} 项工位`}
                                triggerClassName="lbp-select"
                                value={item.station_id}
                                placeholder="选择工位"
                                options={[
                                  { value: '', label: '未选择工位' },
                                  ...stationOptions.map((option) => ({
                                    value: option.station_id,
                                    label: option.station_name,
                                  })),
                                ]}
                                onChange={(value) => updateItem(item.client_key, { station_id: value })}
                              />
                            </td>
                            <td className="lbp-description-cell">
                              <div className="lbp-description-editor">
                                <input className="lbp-description" value={item.description} maxLength={160}
                                  aria-label={`第 ${index + 1} 项 Description`}
                                  onChange={(event) => updateItem(item.client_key, { description: event.target.value })} />
                                {machineItem && (
                                  <span
                                    className="lbp-machine-description"
                                    title={machineItem.description}
                                  >
                                    （{machineItem.description}）
                                  </span>
                                )}
                              </div>
                            </td>
                            {TIME_COLUMNS.map((column) => (
                              <td className="lbp-time-cell" key={column.key}>
                                {(() => {
                                  const timeItem = column.key === 'machine' && machineItem?.time_category === 'machine'
                                    ? machineItem
                                    : item;
                                  if (timeItem.time_category !== column.key) return <span>—</span>;
                                  const isMachineTime = column.key === 'machine';
                                  const value = isMachineTime && machineTimeEdit?.clientKey === timeItem.client_key
                                    ? machineTimeEdit.value
                                    : formatPlanTime(timeItem.standard_time_s);
                                  return (
                                    <input
                                      type="number"
                                      min="0"
                                      step="0.01"
                                      inputMode="decimal"
                                      value={value}
                                      aria-label={`第 ${index + 1} 项 ${isMachineTime ? '设备 ' : ''}${column.label}（秒/件）`}
                                      onFocus={() => {
                                        if (isMachineTime) {
                                          setMachineTimeEdit({
                                            clientKey: timeItem.client_key,
                                            value: formatPlanTime(timeItem.standard_time_s),
                                          });
                                        }
                                      }}
                                      onBlur={() => {
                                        if (isMachineTime) {
                                          setMachineTimeEdit((current) => current?.clientKey === timeItem.client_key ? null : current);
                                        }
                                      }}
                                      onChange={(event) => {
                                        if (isMachineTime) {
                                          setMachineTimeEdit({ clientKey: timeItem.client_key, value: event.target.value });
                                        }
                                        updateItem(timeItem.client_key, { standard_time_s: event.target.value });
                                      }}
                                    />
                                  );
                                })()}
                              </td>
                            ))}
                            <td className="lbp-ct-cell">{stationCt == null ? '—' : stationCt.toFixed(1)}</td>
                            <td className="lbp-wct-track-cell">
                              <PlanWctTimelineCell
                                elapsedSeconds={wctElapsedSeconds}
                                startSeconds={timed?.start_s ?? null}
                                endSeconds={timed?.end_s ?? null}
                                category={item.time_category}
                                description={item.description}
                                stationCode={station?.station_code ?? item.station_code_snapshot ?? '—'}
                                opCode={item.station_operation_mode === 'machine_only'
                                  ? '设备 · 不分配 OP'
                                  : item.op_code || '未分配'}
                                parallelSegments={machineItem ? [{
                                  startSeconds: machineTimed?.start_s ?? null,
                                  endSeconds: machineTimed?.end_s ?? null,
                                  category: machineItem.time_category,
                                  description: machineItem.description,
                                }] : []}
                              />
                            </td>
                            <td className="lbp-actions-cell">
                              <div className="lbp-row-actions">
                                <button
                                  id={actionTriggerId}
                                  type="button"
                                  className="btn ghost sm lbp-row-action-trigger"
                                  popoverTarget={actionDrawerId}
                                  aria-label={`第 ${index + 1} 项行操作`}
                                  title="行操作"
                                >
                                  <span aria-hidden="true">⋯</span>
                                </button>
                                <div
                                  id={actionDrawerId}
                                  popover="auto"
                                  className="lbp-row-action-drawer"
                                  aria-labelledby={actionTriggerId}
                                >
                                  <div className="lbp-row-action-buttons">
                                    <button type="button" className="btn ghost sm" onClick={() => copyItem(item)}>拆分</button>
                                    <button type="button" className="btn ghost sm" onClick={() => openRemoveItemDialog(item.client_key)}
                                      aria-label={`删除第 ${index + 1} 项人员作业${machineItem ? '，设备作业仍保留' : ''}`}>删除</button>
                                  </div>
                                  <div className="lbp-item-advanced">
                                    {isOperatorAssignablePlanItem(item) && (
                                      <div className="lbp-sequence-controls" aria-label="调整当前 OP 的作业顺序">
                                        <button type="button" className="btn ghost sm"
                                          disabled={orderBlockIndex <= 0}
                                          onClick={() => reorderPlanItem(item.client_key, -1)}>↑ 前移</button>
                                        <button type="button" className="btn ghost sm"
                                          disabled={orderBlockIndex < 0 || orderBlockIndex >= orderBlocks.length - 1}
                                          onClick={() => reorderPlanItem(item.client_key, 1)}>↓ 后移</button>
                                      </div>
                                    )}
                                    <label className="lbp-advanced-field">
                                      <span>工位顺序</span>
                                      <input type="number" min="1" step="1" value={item.station_order}
                                        onChange={(event) => updateItem(item.client_key, { station_order: Number(event.target.value) })} />
                                    </label>
                                    {isOperatorAssignablePlanItem(item) && (
                                      <label className="lbp-advanced-field">
                                        <span>OP 顺序</span>
                                        <input type="number" min="1" step="1" value={item.op_order}
                                          onChange={(event) => updateItem(item.client_key, { op_order: Number(event.target.value) })} />
                                      </label>
                                    )}
                                    <label className="lbp-advanced-field">
                                      <span>并行组</span>
                                      <input value={item.parallel_group ?? ''} maxLength={36}
                                        onChange={(event) => updateItem(item.client_key, { parallel_group: event.target.value || null })} />
                                    </label>
                                    {item.time_category === 'wait' && (
                                      <label className="lbp-advanced-field">
                                        <span>等待时人员状态</span>
                                        <SelectMenu
                                          ariaLabel={`第 ${index + 1} 项等待方式`}
                                          triggerClassName="lbp-select"
                                          value={item.wait_mode ?? ''}
                                          placeholder="等待方式"
                                          options={[
                                            { value: '', label: '未设置' },
                                            { value: 'must_attend', label: '必须守候' },
                                            { value: 'free_to_leave', label: '可离岗' },
                                          ]}
                                          onChange={(value) => updateItem(item.client_key, { wait_mode: value ? value as DraftPlanItem['wait_mode'] : null })}
                                        />
                                      </label>
                                    )}
                                    {item.time_category === 'walk' && (
                                      <>
                                        <label className="lbp-advanced-field">
                                          <span>走动起点</span>
                                          <SelectMenu
                                            ariaLabel={`第 ${index + 1} 项走动起点`}
                                            triggerClassName="lbp-select"
                                            value={item.walk_from_station_id ?? ''}
                                            placeholder="选择起点"
                                            options={[
                                              { value: '', label: '选择起点' },
                                              ...stationOptions.map((option) => ({ value: option.station_id, label: option.station_code })),
                                            ]}
                                            onChange={(value) => updateItem(item.client_key, { walk_from_station_id: value || null })}
                                          />
                                        </label>
                                        <label className="lbp-advanced-field">
                                          <span>走动终点</span>
                                          <SelectMenu
                                            ariaLabel={`第 ${index + 1} 项走动终点`}
                                            triggerClassName="lbp-select"
                                            value={item.walk_to_station_id ?? ''}
                                            placeholder="选择终点"
                                            options={[
                                              { value: '', label: '选择终点' },
                                              ...stationOptions.map((option) => ({ value: option.station_id, label: option.station_code })),
                                            ]}
                                            onChange={(value) => updateItem(item.client_key, { walk_to_station_id: value || null })}
                                          />
                                        </label>
                                      </>
                                    )}
                                    {item.time_category === 'machine' && isOperatorAssignablePlanItem(item) && (
                                      <label className="lbp-checkbox">
                                        <input type="checkbox" checked={Boolean(item.operator_required)}
                                          onChange={(event) => updateItem(item.client_key, { operator_required: event.target.checked })} />
                                        人员需看守
                                      </label>
                                    )}
                                    {machineItem && isOperatorAssignablePlanItem(machineItem) && (
                                      <label className="lbp-checkbox">
                                        <input type="checkbox" checked={Boolean(machineItem.operator_required)}
                                          onChange={(event) => updateItem(machineItem.client_key, { operator_required: event.target.checked })} />
                                        设备需人员看守
                                      </label>
                                    )}
                                  </div>
                                </div>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                {items.length === 0 && <p className="lbp-empty-inline">当前方案没有作业。可添加计划作业，或从任务分解副本重新创建。</p>}
                <div className="lbp-editor-foot">
                  <p>标准时间需大于 0 秒，所有作业需分类；保存后会即时检查并行冲突和顺序循环。</p>
                </div>
              </section>
            </form>
          )}
          {!canEdit && (
            <section className="lbp-section" aria-labelledby="lbp-readonly-assignments-title">
              <div className="lbp-section-heading">
                <div>
                  <h2 id="lbp-readonly-assignments-title">OP 作业分配</h2>
                  <p>OP 为方案中的人员编号；工位 CT 取自当前分析结果（与平衡图同源，同一并行阶段取最大值）；WCT 显示方案排程。</p>
                </div>
              </div>
              <ul className="lbp-wct-legend lbp-inline-wct-legend" aria-label="WCT 时间类别图例">
                <li><span className="lbp-wct-swatch lbp-category-work" aria-hidden="true" />Work</li>
                <li><span className="lbp-wct-swatch lbp-category-machine" aria-hidden="true" />Machine</li>
                <li><span className="lbp-wct-swatch lbp-category-walk" aria-hidden="true" />Walk</li>
                <li><span className="lbp-wct-swatch lbp-category-wait" aria-hidden="true" />Wait</li>
              </ul>
              <p id="lbp-readonly-time-basis-note" className="lbp-time-basis-note">
                Work / Walk / Wait 为含评比与宽放的人员标准工时；Machine 为设备区间实测时长，不含人员评比与宽放，起止重合时数值仍可能不同。
              </p>
              <div className="lbp-table-wrap lbp-edit-table-wrap" role="region" aria-label="OP 作业分配与人员 WCT，可横向滚动" tabIndex={0}>
                <table className="lbp-data-table lbp-readonly-table lbp-wct-assignment-table" aria-describedby="lbp-readonly-time-basis-note">
                  <caption>
                    计划作业分配与人员 / 设备 WCT（时间单位：秒/件）
                    <span className="lbp-assignment-row-count" aria-live="polite">
                      {visibleAssignmentDisplayRows.length === assignmentDisplayRows.length
                        ? ` · 共 ${assignmentDisplayRows.length} 项`
                        : ` · 显示 ${visibleAssignmentDisplayRows.length} / ${assignmentDisplayRows.length} 项`}
                    </span>
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">OP</th>
                      <th scope="col">
                        <div className="lbp-assignment-column-heading">
                          <span>Code</span>
                          <AssignmentColumnFilter
                            id="lbp-readonly-code-filter"
                            label="Code"
                            options={codeFilterOptions}
                            selectedValues={selectedCodeFilters}
                            onToggle={toggleCodeFilter}
                            onClear={() => setSelectedCodeFilters(new Set())}
                          />
                        </div>
                      </th>
                      <th scope="col">
                        <div className="lbp-assignment-column-heading">
                          <span>Station</span>
                          <AssignmentColumnFilter
                            id="lbp-readonly-station-filter"
                            label="Station"
                            options={stationFilterOptions}
                            selectedValues={selectedStationFilters}
                            onToggle={toggleStationFilter}
                            onClear={() => setSelectedStationFilters(new Set())}
                          />
                        </div>
                      </th>
                      <th scope="col">Description</th>
                      {TIME_COLUMNS.map((column) => <th key={column.key} scope="col" aria-label={`${column.label}（秒/件）`}>{column.shortLabel}</th>)}
                      <th scope="col">工位 CT</th>
                      <th scope="col" className="lbp-wct-axis-cell">
                        人员 / 设备 WCT（秒）
                        <PlanWctTimelineAxis
                          elapsedSeconds={wctElapsedSeconds}
                          emptyLabel="暂无可用排程"
                        />
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleAssignmentDisplayRows.length === 0 && assignmentDisplayRows.length > 0 && (
                      <tr className="lbp-filter-empty">
                        <td colSpan={TIME_COLUMNS.length + 6}>
                          当前筛选没有作业。
                          <button type="button" className="btn ghost sm" onClick={clearAssignmentFilters}>清除筛选</button>
                        </td>
                      </tr>
                    )}
                    {visibleAssignmentDisplayRows.map(({ item, machineItem }) => {
                      const wctTimes = planWctTimeCells(item, machineItem);
                      const station = stationById.get(item.station_id);
                      const code = station?.station_code ?? item.station_code_snapshot ?? '';
                      const codeBackground = codeRowBackgrounds.get(normalizePlanCode(code)) ?? 'var(--card-solid)';
                      const timed = wctTimelineById.get(item.item_id ?? item.client_key);
                      const machineTimed = machineItem
                        ? wctTimelineById.get(machineItem.item_id ?? machineItem.client_key)
                        : undefined;
                      const stationCt = stationCtByItemKey.get(item.client_key);
                      return (
                        <tr key={item.client_key} className="lbp-code-color-row" style={{ backgroundColor: codeBackground }}>
                          <th scope="row">
                            {item.station_operation_mode === 'machine_only'
                              ? <span title="纯设备作业计入工位 CT，不计入 OP 人工负荷">设备 · 不分配 OP</span>
                              : item.op_code || '未分配'}
                          </th>
                          <td className="lbp-code-cell">{station?.station_code ?? item.station_code_snapshot ?? '—'}</td>
                          <td>{station?.station_name ?? item.station_name_snapshot ?? '—'}</td>
                          <td className="lbp-description-cell">
                            <details className="lbp-readonly-description">
                              <summary title={machineItem
                                ? `${item.description}（${machineItem.description}）`
                                : item.description}
                              >
                                {item.description}{machineItem && `（${machineItem.description}）`}
                              </summary>
                              <div aria-hidden="true">
                                {item.description}{machineItem && `（${machineItem.description}）`}
                              </div>
                            </details>
                          </td>
                          {TIME_COLUMNS.map((column) => (
                            <td key={column.key}>
                              {wctTimes[column.key] === null ? '—' : wctTimes[column.key]?.toFixed(1)}
                            </td>
                          ))}
                          <td className="lbp-ct-cell">{stationCt == null ? '—' : stationCt.toFixed(1)}</td>
                          <td className="lbp-wct-track-cell">
                            <PlanWctTimelineCell
                              elapsedSeconds={wctElapsedSeconds}
                              startSeconds={timed?.start_s ?? null}
                              endSeconds={timed?.end_s ?? null}
                              category={item.time_category}
                              description={item.description}
                              stationCode={station?.station_code ?? item.station_code_snapshot ?? '—'}
                              opCode={item.station_operation_mode === 'machine_only'
                                ? '设备 · 不分配 OP'
                                : item.op_code || '未分配'}
                              parallelSegments={machineItem ? [{
                                startSeconds: machineTimed?.start_s ?? null,
                                endSeconds: machineTimed?.end_s ?? null,
                                category: machineItem.time_category,
                                description: machineItem.description,
                              }] : []}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}
            </>
          )}
          </section>

          <section
            id="lbp-panel-balance"
            className="lbp-tabpanel"
            role="tabpanel"
            aria-labelledby="lbp-tab-balance"
            hidden={activeTab !== 'balance'}
            tabIndex={0}
          >
            {activeTab === 'balance' && (
              <PlanCharts bundle={bundle} analysis={activeAnalysis ?? bundle.analysis} items={chartItems} />
            )}
          </section>

          {bundle.plan.status === 'in_review' && bundle.can_approve && (
            <section className="lbp-review-actions" aria-label="负责人审批">
              <div>
                <h2>负责人审批</h2>
                <p>审批通过后，此方案将成为任务详情的默认规划视图。</p>
              </div>
              <label className="lbp-control">
                <span>退回意见</span>
                <input value={reviewNote} maxLength={512} onChange={(event) => setReviewNote(event.target.value)} />
              </label>
              <button type="button" className="btn ghost" disabled={busy || !reviewNote.trim()} onClick={() => void runAction('reject')}>退回修改</button>
              <button type="button" className="btn primary" disabled={busy || submitDisabled} onClick={() => void runAction('publish')}>审批并发布</button>
            </section>
          )}
          {canEdit && bundle.plan.status === 'draft' && (
            <section className="lbp-submit-bar" aria-label="方案送审">
              <div>
                <strong>送交任务负责人审批</strong>
                <span>
                  {draftTouched ? '请先保存当前修改。'
                    : !sourceIsCurrent ? '来源动作分解已变化，请从最新任务数据新建副本。'
                      : issueCount > 0 ? `仍有 ${issueCount} 项校验未通过，请在“作业分配”中完善。`
                        : '送审后方案将锁定，负责人可发布或退回。'}
                </span>
              </div>
              {issueCount > 0 && (
                <button type="button" className="btn ghost" onClick={() => setActiveTab('assignment')}>查看校验</button>
              )}
              <button type="button" className="btn primary" disabled={busy || submitDisabled} onClick={() => void runAction('submit')}>送负责人审批</button>
            </section>
          )}
          {publishedPlans.length > 0 && (
            <p className="lbp-published-footnote">当前任务已发布 {publishedPlans.length} 个方案；最新发布版本会作为任务详情默认规划视图。</p>
          )}
        </>
      )}
      <dialog
        ref={deleteDialogRef}
        className="lbp-delete-dialog"
        aria-labelledby="lbp-delete-dialog-title"
        aria-describedby="lbp-delete-dialog-description"
      >
        <h2 id="lbp-delete-dialog-title">删除草稿方案</h2>
        <p id="lbp-delete-dialog-description">
          将永久删除“{bundle?.plan.plan_name ?? ''}”及其作业、人员分配和依赖关系。已送审或发布的方案不能删除；已有后续副本的方案会受到保护。
        </p>
        {deleteError && <p className="task-error" role="alert">{deleteError}</p>}
        <div className="lbp-delete-dialog-actions">
          <button
            type="button"
            className="btn ghost sm"
            autoFocus
            disabled={busy}
            onClick={() => deleteDialogRef.current?.close()}
          >
            取消
          </button>
          <button type="button" className="btn danger sm" disabled={busy} onClick={() => void deletePlan()}>
            {busy ? '正在删除…' : '删除草稿'}
          </button>
        </div>
      </dialog>
      <dialog
        ref={removeItemDialogRef}
        className="lbp-delete-dialog"
        aria-labelledby="lbp-remove-item-title"
        aria-describedby="lbp-remove-item-description"
      >
        <h2 id="lbp-remove-item-title">删除动作要素并记录原因</h2>
        <p id="lbp-remove-item-description">
          {removeTarget
            ? `${removeTarget.station_code_snapshot ?? stationById.get(removeTarget.station_id)?.station_code ?? '未分配工位'} · ${removeTarget.description} · ${formatPlanTime(removeTarget.standard_time_s)} 秒/件${removeTargetDisplay?.machineItem ? `；关联设备作业“${removeTargetDisplay.machineItem.description}”仍保留` : ''}。移除后该计划工时会减少；来源动作若遗漏，工时可能偏短。`
            : '移除作业后可能导致动作要素不完整，计划工时偏短。'}
        </p>
        <form onSubmit={confirmRemoveItem}>
          <label className="lbp-removal-reason">
            <span>移除原因（必填）</span>
            <textarea
              value={removalReason}
              minLength={2}
              maxLength={512}
              required
              rows={3}
              aria-describedby="lbp-removal-reason-hint"
              onChange={(event) => setRemovalReason(event.target.value)}
            />
          </label>
          <small id="lbp-removal-reason-hint">例如：重复要素、合并到其他作业、来源分解错误；保存后可在“删除记录”中查询。</small>
          <div className="lbp-delete-dialog-actions">
            <button
              type="button"
              className="btn ghost sm"
              autoFocus
              onClick={() => removeItemDialogRef.current?.close()}
            >
              取消
            </button>
            <button
              type="submit"
              className="btn danger sm"
              disabled={!removeTarget || removalReason.trim().length < 2}
            >
              移除并记录
            </button>
          </div>
        </form>
      </dialog>
      <dialog
        ref={removalHistoryDialogRef}
        className="lbp-removal-history-dialog"
        aria-labelledby="lbp-removal-history-title"
      >
        <header className="lbp-removal-history-head">
          <h2 id="lbp-removal-history-title">动作要素删除记录</h2>
          <button type="button" className="btn ghost sm" onClick={() => removalHistoryDialogRef.current?.close()}>关闭</button>
        </header>
        <form
          className="lbp-removal-history-search"
          onSubmit={(event) => {
            event.preventDefault();
            void loadRemovalHistory(removalHistoryQuery, 1);
          }}
        >
          <label className="lbp-control">
            <span>搜索动作、工位、原因或操作人</span>
            <input
              type="search"
              value={removalHistoryQuery}
              maxLength={128}
              onChange={(event) => setRemovalHistoryQuery(event.target.value)}
            />
          </label>
          <button type="submit" className="btn ghost sm" disabled={removalHistoryBusy}>搜索</button>
        </form>
        {removalHistoryError && <p className="task-error" role="alert">{removalHistoryError}</p>}
        {removalHistoryBusy ? (
          <p role="status">正在加载删除记录…</p>
        ) : removalHistory.length === 0 ? (
          <p className="lbp-removal-history-empty">没有匹配的删除记录。</p>
        ) : (
          <div className="lbp-removal-history-list" role="region" aria-label="动作要素删除记录">
            <table className="lbp-data-table">
              <caption>已显示 {removalHistory.length} / {removalHistoryTotal} 条匹配记录</caption>
              <thead>
                <tr>
                  <th scope="col">时间 / 操作人</th>
                  <th scope="col">工位 / OP</th>
                  <th scope="col">动作要素</th>
                  <th scope="col">原工时</th>
                  <th scope="col">移除原因</th>
                </tr>
              </thead>
              <tbody>
                {removalHistory.map((entry) => (
                  <tr key={entry.log_id}>
                    <td>{new Date(entry.created_at).toLocaleString()}<br />{entry.operator}</td>
                    <td>{entry.station_code_snapshot || entry.station_id} / {entry.op_code}</td>
                    <td>{entry.description}</td>
                    <td>{formatPlanTime(entry.standard_time_s)} s</td>
                    <td>{entry.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {removalHistory.length < removalHistoryTotal && (
          <button
            type="button"
            className="btn ghost sm"
            disabled={removalHistoryBusy}
            onClick={() => void loadRemovalHistory(removalHistoryQuery, removalHistoryPage + 1, true)}
          >
            {removalHistoryBusy ? '加载中…' : '加载更多记录'}
          </button>
        )}
      </dialog>
    </main>
  );
}
