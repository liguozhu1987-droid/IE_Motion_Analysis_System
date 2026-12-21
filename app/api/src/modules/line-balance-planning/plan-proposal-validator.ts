/**
 * 线平衡 AI 提案校验器（A 批）。
 *
 * 纯函数：不访问数据库、不调用 LLM。输入提案 + 当前方案快照，输出违规码与处置。
 * 违规码与设计文档 §3 对齐；`objective-regression` 依赖评分卡，留待 B 后续批次。
 */
import type { PlanTimeCategory } from '../../entities/line-balance-plan-item.entity';
import type { PlanningAnalysis, PlanningItem, PlanningOperator, PlanningStation } from './planning-engine';
import { analyzeLineBalancePlan } from './planning-engine';
import {
  ConstraintElement, ConstraintItem, DEFAULT_ROUTE_RULE, ROUTE_ISSUE_CODES, RouteGraph, RouteRuleConfig,
  SourceTimeExpectation, validateRouteOrder, validateTaktFeasibility, validateTimeConservation,
} from './plan-constraints';
import {
  FORBIDDEN_OPERATION_FIELDS, LineBalanceProposal, OPERATION_FIELDS, OPERATION_TYPES, PROPOSAL_INTENTS,
  PROPOSAL_LIMITS, ProposalOperation, ProposalOperationType, proposalItemKey,
} from './plan-proposal.types';
import { scoreLineBalancePlan, Scorecard } from './plan-scorecard';

export const PROPOSAL_VIOLATION_CODES = {
  schema: 'proposal-schema',
  timeField: 'proposal-time-field',
  entityField: 'proposal-entity-field',
  ref: 'proposal-ref',
  dupTarget: 'proposal-dup-target',
  routeStageOrder: 'route-stage-order',
  routeAnchorMoved: 'route-anchor-moved',
  routeEdgeOrder: 'route-edge-order',
  routeEdgeCycle: 'route-edge-cycle',
  routeWindow: 'route-window',
  timeConservation: 'time-conservation',
  mergeSource: 'proposal-merge-source',
  splitCount: 'proposal-split-count',
  deleteNoReason: 'proposal-delete-no-reason',
  operatorParallelConflict: 'operator-parallel-conflict',
  stationOrderCollision: 'station-order-collision',
  dependencyCycle: 'dependency-cycle',
  overTakt: 'over-takt',
  proposalBudget: 'proposal-budget',
} as const;

/** 依赖评分指标，A/B 批次不实现，保留在协议清单中。 */
export const DEFERRED_VIOLATION_CODES = ['objective-regression'] as const;

export type ProposalViolationSeverity = 'blocking' | 'drop_op' | 'flag';

export interface ProposalViolation {
  code: string;
  severity: ProposalViolationSeverity;
  item_keys: string[];
  message: string;
}

export interface ProposalItem extends PlanningItem {
  source_element_id?: string | null;
  source_segment_id?: string | null;
  source_seq?: number | null;
  /** 显式优先图节点（DDL 待授权，未回填时按 source_element_id 反查） */
  route_node_id?: string | null;
  description?: string | null;
  activity_kind?: 'cycle' | 'periodic';
  frequency_qty?: number;
  frequency_unit?: 'piece' | 'cycle';
  station_code_snapshot?: string | null;
  station_name_snapshot?: string | null;
  source_derived?: boolean;
}

export interface ProposalValidationContext {
  plan_id: string;
  baseline_version_no: number;
  stations: PlanningStation[];
  operators: PlanningOperator[];
  items: ProposalItem[];
  takt_s: number | null;
  elements?: ConstraintElement[];
  expectations?: SourceTimeExpectation[];
  rule?: RouteRuleConfig;
  /** 显式优先图（E 批，DDL 待授权）；缺省时取 rule.graph */
  graph?: RouteGraph | null;
  /** 来源动作可移动窗口：source_element_id → 允许的 station_id；缺省不校验窗口 */
  windows?: Record<string, string[]>;
  /** 基线方案分析结果；提供时计算评分卡并给出 objective-regression 提示 */
  baseline_analysis?: PlanningAnalysis | null;
}

export interface ProposalValidationResult {
  ok: boolean;
  violations: ProposalViolation[];
  normalized_operations: ProposalOperation[];
  resulting_items: ProposalItem[];
  dropped_operations: number;
  scorecard: Scorecard | null;
  validation_trace: { checked: string[]; blocking: number; dropped: number; flagged: number };
}

interface WorkingItem extends ProposalItem {
  key: string;
}

const TOP_LEVEL_FIELDS = [
  'proposal_id', 'plan_id', 'baseline_version_no', 'prompt_version', 'model',
  'intent', 'summary', 'operations', 'ecrs_notes', 'risks',
];

const TIME_FIELD_KEYS = new Set([
  'standard_time_s', 'source_std_time_s', 'std_time_s', 'machine_time_s', 'equipment_time_s',
  'work_time_s', 'walk_time_s', 'wait_time_s', 'cycle_time_s', 'takt_s',
  'price', 'amount', 'cost', 'annual_yuan',
]);

const ENTITY_FIELD_KEYS = new Set([
  'tenant_id', 'task_id', 'plan_id', 'item_id', 'station_uuid',
  'status', 'created_by', 'updated_by', 'version_no',
  'sql', 'ddl', 'table', 'column',
]);

const isPlainObject = (value: unknown): value is Record<string, unknown> => Boolean(value)
  && typeof value === 'object' && !Array.isArray(value);

const finiteInt = (value: unknown, min: number, max: number): boolean =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

const round2 = (value: number): number => Math.round((value + Number.EPSILON) * 100) / 100;

function collectForbiddenFields(value: unknown, seen = new Set<string>()): string[] {
  if (Array.isArray(value)) return value.flatMap((row) => collectForbiddenFields(row, seen));
  if (!isPlainObject(value)) return [];
  const found: string[] = [];
  for (const [key, child] of Object.entries(value)) {
    if (FORBIDDEN_OPERATION_FIELDS.includes(key) && !seen.has(key)) {
      seen.add(key);
      found.push(key);
    }
    found.push(...collectForbiddenFields(child, seen));
  }
  return found;
}

function schemaMessages(proposal: unknown, context: ProposalValidationContext): string[] {
  if (!isPlainObject(proposal)) return ['提案必须是 JSON 对象'];
  const errors: string[] = [];
  for (const key of Object.keys(proposal)) {
    if (!TOP_LEVEL_FIELDS.includes(key)) errors.push(`不允许的顶层字段「${key}」`);
  }
  if (typeof proposal.proposal_id !== 'string' || !proposal.proposal_id.trim()) errors.push('proposal_id 必须是非空字符串');
  if (typeof proposal.plan_id !== 'string' || proposal.plan_id !== context.plan_id) errors.push('plan_id 必须与当前方案一致');
  if (!finiteInt(proposal.baseline_version_no, 1, 1_000_000)) errors.push('baseline_version_no 必须是正整数');
  else if (proposal.baseline_version_no !== context.baseline_version_no) errors.push('提案基线版本与当前版本不一致，需重新生成');
  if (!PROPOSAL_INTENTS.includes(proposal.intent as never)) errors.push('intent 不在允许枚举内');
  if (proposal.summary !== undefined && (typeof proposal.summary !== 'string' || proposal.summary.length > PROPOSAL_LIMITS.max_summary_length)) {
    errors.push(`summary 超过 ${PROPOSAL_LIMITS.max_summary_length} 字`);
  }
  if (!Array.isArray(proposal.operations) || proposal.operations.length === 0) errors.push('operations 不能为空');
  if (Array.isArray(proposal.operations) && proposal.operations.length > PROPOSAL_LIMITS.max_operations) {
    errors.push(`operations 超过 ${PROPOSAL_LIMITS.max_operations} 条`);
  }
  for (const [index, raw] of (Array.isArray(proposal.operations) ? proposal.operations : []).entries()) {
    errors.push(...operationSchemaMessages(raw, index));
  }
  if (proposal.ecrs_notes !== undefined && !Array.isArray(proposal.ecrs_notes)) errors.push('ecrs_notes 必须是数组');
  if (proposal.risks !== undefined && !Array.isArray(proposal.risks)) errors.push('risks 必须是数组');
  return errors;
}

function operationSchemaMessages(raw: unknown, index: number): string[] {
  const label = `operations[${index}]`;
  if (!isPlainObject(raw)) return [`${label} 必须是对象`];
  const type = raw.type as ProposalOperationType;
  if (!OPERATION_TYPES.includes(type)) return [`${label}.type 不在允许的操作类型内`];
  const allowed = OPERATION_FIELDS[type];
  const errors: string[] = [];
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) errors.push(`${label} 不允许字段「${key}」`);
  }
  const requireString = (key: string, max = 200) => {
    if (typeof raw[key] !== 'string' || !(raw[key] as string).trim()) errors.push(`${label}.${key} 必须是非空字符串`);
    else if ((raw[key] as string).length > max) errors.push(`${label}.${key} 超长`);
  };
  const requireKeys = (key: string, min: number, max: number) => {
    const value = raw[key];
    if (!Array.isArray(value) || value.length < min || value.length > max) {
      errors.push(`${label}.${key} 必须是 ${min}~${max} 项的数组`);
      return;
    }
    if (value.some((row) => typeof row !== 'string' || !row.trim())) errors.push(`${label}.${key} 含非法项`);
  };
  switch (type) {
    case 'move_item':
      requireString('item_key');
      errors.push(...targetMessages(raw.target, `${label}.target`));
      break;
    case 'move_group':
      requireKeys('item_keys', 2, PROPOSAL_LIMITS.max_group_items);
      errors.push(...targetMessages(raw.target, `${label}.target`));
      break;
    case 'reorder_station':
      requireString('station_id');
      requireKeys('ordered_item_keys', 1, 60);
      break;
    case 'assign_op':
      requireString('item_key');
      requireString('op_code', 16);
      break;
    case 'merge_items':
      requireKeys('item_keys', 2, 10);
      requireString('label', 120);
      break;
    case 'split_item':
      requireString('item_key');
      if (!finiteInt(raw.part_count, 2, PROPOSAL_LIMITS.max_split_parts)) errors.push(`${label}.part_count 必须是 2~${PROPOSAL_LIMITS.max_split_parts} 的整数`);
      break;
    case 'set_parallel':
      requireKeys('item_keys', 2, 10);
      requireString('parallel_group', 32);
      break;
    case 'unset_parallel':
      requireKeys('item_keys', 1, 10);
      break;
    case 'remove_item':
      requireString('item_key');
      if (typeof raw.reason_text !== 'string' || (raw.reason_text as string).length > PROPOSAL_LIMITS.max_note_length) {
        errors.push(`${label}.reason_text 必须是字符串且不超过 ${PROPOSAL_LIMITS.max_note_length} 字`);
      }
      break;
    case 'add_note':
      if (raw.item_key !== undefined) requireString('item_key');
      requireString('note', PROPOSAL_LIMITS.max_note_length);
      break;
    default:
      break;
  }
  return errors;
}

function targetMessages(raw: unknown, label: string): string[] {
  if (!isPlainObject(raw)) return [`${label} 必须是对象`];
  const errors: string[] = [];
  for (const key of Object.keys(raw)) {
    if (!['station_id', 'op_code', 'station_order', 'op_order'].includes(key)) errors.push(`${label} 不允许字段「${key}」`);
  }
  if (typeof raw.station_id !== 'string' || !raw.station_id.trim()) errors.push(`${label}.station_id 必须是非空字符串`);
  if (typeof raw.op_code !== 'string' || !raw.op_code.trim()) errors.push(`${label}.op_code 必须是非空字符串`);
  if (!finiteInt(raw.station_order, 1, 999)) errors.push(`${label}.station_order 必须是 1~999 的整数`);
  if (!finiteInt(raw.op_order, 1, 999)) errors.push(`${label}.op_order 必须是 1~999 的整数`);
  return errors;
}

function pushUnique(rows: ProposalViolation[], violation: ProposalViolation): void {
  const key = `${violation.code}\u0000${violation.item_keys.join(',')}`;
  if (rows.some((row) => `${row.code}\u0000${row.item_keys.join(',')}` === key)) return;
  rows.push(violation);
}

/**
 * 校验提案：结构化校验 → 模拟应用 → 路线/守恒/节拍/引擎冲突复核。
 * 结构性错误（schema/时间字段/实体字段/引用/工时）一律 blocking；
 * 重复目标与缺删除原因降级为 drop_op；窗口越界为 flag。
 */
export function validateLineBalanceProposal(
  proposal: unknown,
  context: ProposalValidationContext,
): ProposalValidationResult {
  const violations: ProposalViolation[] = [];
  const checked: string[] = [];
  let resultingItems: ProposalItem[] = [];
  const blocking = () => violations.some((row) => row.severity === 'blocking');
  const finish = (operations: ProposalOperation[], dropped: number): ProposalValidationResult => ({
    ok: !blocking(),
    violations,
    normalized_operations: operations,
    resulting_items: resultingItems,
    dropped_operations: dropped,
    scorecard: null,
    validation_trace: {
      checked,
      blocking: violations.filter((row) => row.severity === 'blocking').length,
      dropped: violations.filter((row) => row.severity === 'drop_op').length,
      flagged: violations.filter((row) => row.severity === 'flag').length,
    },
  });

  checked.push('forbidden-fields');
  if (isPlainObject(proposal) && Array.isArray(proposal.operations)) {
    const forbidden = collectForbiddenFields(proposal.operations);
    const timeFields = forbidden.filter((key) => TIME_FIELD_KEYS.has(key));
    const entityFields = forbidden.filter((key) => ENTITY_FIELD_KEYS.has(key));
    if (timeFields.length > 0) {
      pushUnique(violations, {
        code: PROPOSAL_VIOLATION_CODES.timeField,
        severity: 'blocking',
        item_keys: [],
        message: `提案包含工时/金额字段：${timeFields.join('、')}（只能由服务端从来源与规则计算）`,
      });
    }
    if (entityFields.length > 0) {
      pushUnique(violations, {
        code: PROPOSAL_VIOLATION_CODES.entityField,
        severity: 'blocking',
        item_keys: [],
        message: `提案包含数据库实体字段：${entityFields.join('、')}（提案不得直接操作实体状态）`,
      });
    }
    if (timeFields.length > 0 || entityFields.length > 0) return finish([], 0);
  }

  checked.push('schema');
  const schemaErrors = schemaMessages(proposal, context);
  if (schemaErrors.length > 0) {
    for (const message of schemaErrors) {
      pushUnique(violations, {
        code: PROPOSAL_VIOLATION_CODES.schema, severity: 'blocking', item_keys: [], message,
      });
    }
    return finish([], 0);
  }
  const parsed = proposal as LineBalanceProposal;

  checked.push('budget');
  const totalKeys = parsed.operations.reduce((sum, op) => sum + ('item_keys' in op ? op.item_keys.length : 1), 0);
  if (parsed.operations.length > PROPOSAL_LIMITS.max_operations || totalKeys > 200) {
    pushUnique(violations, {
      code: PROPOSAL_VIOLATION_CODES.proposalBudget,
      severity: 'blocking',
      item_keys: [],
      message: `提案规模超限：${parsed.operations.length} 条操作 / ${totalKeys} 个作业引用`,
    });
    return finish(parsed.operations, 0);
  }

  const stationById = new Map(context.stations.map((row) => [row.station_id, row]));
  const opCodes = new Set(context.operators.map((row) => row.op_code));
  const working = new Map<string, WorkingItem>();
  for (const item of context.items) {
    const key = proposalItemKey(item);
    working.set(key, { ...item, key });
  }

  const requireKeys = (keys: string[]): boolean => {
    const missing = keys.filter((key) => !working.has(key));
    if (missing.length === 0) return true;
    pushUnique(violations, {
      code: PROPOSAL_VIOLATION_CODES.ref,
      severity: 'blocking',
      item_keys: missing,
      message: `提案引用了当前方案中不存在的作业：${missing.join('、')}`,
    });
    return false;
  };

  checked.push('operations');
  const normalized: ProposalOperation[] = [];
  const affectedItemKeys = new Set<string>();
  let dropped = 0;
  const keysFor = (op: ProposalOperation): string[] => {
    if ('item_keys' in op) return op.item_keys;
    if (op.type === 'reorder_station') return op.ordered_item_keys;
    if (op.type === 'add_note') return op.item_key ? [op.item_key] : [];
    return [op.item_key];
  };

  for (const op of parsed.operations) {
    const keys = keysFor(op);
    if (op.type !== 'add_note') {
      for (const key of keys) affectedItemKeys.add(key);
    }
    if (!requireKeys(keys)) return finish(normalized, dropped);
    const snapshot = new Map([...working].map(([key, item]) => [key, { ...item }]));

    switch (op.type) {
      case 'move_item':
      case 'move_group': {
        if (!stationById.has(op.target.station_id) || (opCodes.size > 0 && !opCodes.has(op.target.op_code))) {
          pushUnique(violations, {
            code: PROPOSAL_VIOLATION_CODES.ref, severity: 'blocking', item_keys: keys,
            message: `目标工位或人员编号不在当前方案白名单内：${op.target.station_id} / ${op.target.op_code}`,
          });
          return finish(normalized, dropped);
        }
        for (const key of keys) {
          const item = working.get(key)!;
          working.set(key, {
            ...item,
            station_id: op.target.station_id,
            op_code: op.target.op_code,
            station_order: op.target.station_order,
            op_order: op.target.op_order,
          });
        }
        if (hasDuplicateSlot(working, keys)) {
          for (const [key, item] of snapshot) working.set(key, item);
          dropped += 1;
          pushUnique(violations, {
            code: PROPOSAL_VIOLATION_CODES.dupTarget, severity: 'drop_op', item_keys: keys,
            message: '目标位置已被未声明并行的作业占用，已丢弃该搬移操作',
          });
          continue;
        }
        break;
      }
      case 'reorder_station': {
        if (!stationById.has(op.station_id)) {
          pushUnique(violations, {
            code: PROPOSAL_VIOLATION_CODES.ref, severity: 'blocking', item_keys: keys,
            message: `重排目标工位不存在：${op.station_id}`,
          });
          return finish(normalized, dropped);
        }
        const onStation = [...working.entries()].filter(([, item]) => item.station_id === op.station_id);
        const listed = new Set(op.ordered_item_keys);
        if ([...listed].some((key) => !working.has(key) || working.get(key)!.station_id !== op.station_id)) {
          pushUnique(violations, {
            code: PROPOSAL_VIOLATION_CODES.ref, severity: 'blocking', item_keys: [...listed],
            message: '站内重排引用了不属于该工位的作业',
          });
          return finish(normalized, dropped);
        }
        const orderedKeys = [
          ...op.ordered_item_keys,
          ...onStation.map(([key]) => key).filter((key) => !listed.has(key)),
        ];
        orderedKeys.forEach((key, index) => {
          const item = working.get(key)!;
          working.set(key, { ...item, station_order: index + 1 });
        });
        break;
      }
      case 'assign_op': {
        if (opCodes.size > 0 && !opCodes.has(op.op_code)) {
          pushUnique(violations, {
            code: PROPOSAL_VIOLATION_CODES.ref, severity: 'blocking', item_keys: keys,
            message: `人员编号不存在：${op.op_code}`,
          });
          return finish(normalized, dropped);
        }
        const item = working.get(op.item_key)!;
        working.set(op.item_key, { ...item, op_code: op.op_code });
        break;
      }
      case 'merge_items': {
        const rows = op.item_keys.map((key) => working.get(key)!);
        const sameSource = new Set(rows.map((row) => `${row.source_element_id ?? ''}\u0000${row.time_category ?? ''}`));
        if (!rows[0].source_element_id || sameSource.size !== 1) {
          pushUnique(violations, {
            code: PROPOSAL_VIOLATION_CODES.mergeSource, severity: 'blocking', item_keys: op.item_keys,
            message: '合并只能发生在同一来源动作、同一人/机侧，或手工新增作业之间',
          });
          return finish(normalized, dropped);
        }
        const [firstKey] = op.item_keys;
        const total = round2(rows.reduce((sum, row) => sum + Number(row.standard_time_s), 0));
        const first = working.get(firstKey)!;
        working.set(firstKey, { ...first, standard_time_s: total, description: op.label });
        for (const key of op.item_keys.slice(1)) working.delete(key);
        break;
      }
      case 'split_item': {
        const item = working.get(op.item_key)!;
        const rawPart = Number(item.standard_time_s) / op.part_count;
        const perPart = round2(rawPart);
        if (op.part_count < 2 || op.part_count > PROPOSAL_LIMITS.max_split_parts || rawPart < 0.01 - 1e-9) {
          pushUnique(violations, {
            code: PROPOSAL_VIOLATION_CODES.splitCount, severity: 'blocking', item_keys: [op.item_key],
            message: `拆分件数或单件工时不合法：${op.part_count} 件 × ${perPart} 秒`,
          });
          return finish(normalized, dropped);
        }
        working.delete(op.item_key);
        let remaining = round2(Number(item.standard_time_s));
        for (let index = 0; index < op.part_count; index += 1) {
          const partTime = index === op.part_count - 1 ? remaining : perPart;
          remaining = round2(remaining - partTime);
          working.set(`${op.item_key}#${index + 1}`, {
            ...item,
            key: `${op.item_key}#${index + 1}`,
            standard_time_s: partTime,
          });
        }
        break;
      }
      case 'set_parallel': {
        const rows = op.item_keys.map((key) => working.get(key)!);
        if (new Set(rows.map((row) => row.station_id)).size !== 1) {
          pushUnique(violations, {
            code: PROPOSAL_VIOLATION_CODES.ref, severity: 'blocking', item_keys: op.item_keys,
            message: '并行组要求所有作业位于同一工位',
          });
          return finish(normalized, dropped);
        }
        const stage = rows[0].station_order;
        for (const key of op.item_keys) {
          const item = working.get(key)!;
          working.set(key, { ...item, parallel_group: op.parallel_group, station_order: stage });
        }
        break;
      }
      case 'unset_parallel': {
        for (const key of op.item_keys) {
          const item = working.get(key)!;
          working.set(key, { ...item, parallel_group: null });
        }
        break;
      }
      case 'remove_item': {
        if (!op.reason_text.trim()) {
          dropped += 1;
          pushUnique(violations, {
            code: PROPOSAL_VIOLATION_CODES.deleteNoReason, severity: 'drop_op', item_keys: [op.item_key],
            message: '删除建议缺少原因，已丢弃',
          });
          continue;
        }
        // 删除建议不直接应用：需人工确认后走 save 的删除原因审计。
        break;
      }
      case 'add_note':
        break;
      default:
        break;
    }
    // 操作已校验并应用，进入"已规范化"清单（删除建议除外）。
    if (op.type !== 'remove_item') normalized.push(op);
  }

  checked.push('route-order');
  const constraintItems: ConstraintItem[] = [...working.values()].map((item) => ({
    item_id: item.key,
    station_id: item.station_id,
    station_order: Number(item.station_order),
    op_order: Number(item.op_order),
    time_category: item.time_category as PlanTimeCategory | null,
    standard_time_s: Number(item.standard_time_s),
    source_element_id: item.source_element_id ?? null,
    route_node_id: item.route_node_id ?? null,
  }));
  const routeIssues = validateRouteOrder({
    stations: context.stations.map((row) => ({
      station_id: row.station_id,
      seq_no: row.seq_no,
      station_code: row.station_code,
      station_name: row.station_name,
      operation_mode: row.operation_mode ?? null,
    })),
    elements: context.elements ?? [],
    items: constraintItems,
    rule: context.rule ?? DEFAULT_ROUTE_RULE,
    graph: context.graph ?? null,
  });
  const issueCodeMap: Record<string, string> = {
    [ROUTE_ISSUE_CODES.stageOrder]: PROPOSAL_VIOLATION_CODES.routeStageOrder,
    [ROUTE_ISSUE_CODES.edgeOrder]: PROPOSAL_VIOLATION_CODES.routeEdgeOrder,
    [ROUTE_ISSUE_CODES.edgeCycle]: PROPOSAL_VIOLATION_CODES.routeEdgeCycle,
  };
  for (const issue of routeIssues) {
    pushUnique(violations, {
      code: issueCodeMap[issue.code] ?? PROPOSAL_VIOLATION_CODES.routeAnchorMoved,
      severity: 'blocking',
      item_keys: issue.item_ids,
      message: issue.message,
    });
  }

  checked.push('route-window');
  if (context.windows) {
    for (const item of working.values()) {
      const elementId = item.source_element_id;
      const allowed = elementId ? context.windows[elementId] : undefined;
      if (allowed && !allowed.includes(item.station_id)) {
        pushUnique(violations, {
          code: PROPOSAL_VIOLATION_CODES.routeWindow, severity: 'flag', item_keys: [item.key],
          message: `作业「${item.key}」被移到来源动作允许窗口之外：${item.station_id}`,
        });
      }
    }
  }

  checked.push('time-conservation');
  if (context.expectations && context.expectations.length > 0) {
    for (const issue of validateTimeConservation({ items: constraintItems, expectations: context.expectations })) {
      pushUnique(violations, {
        code: PROPOSAL_VIOLATION_CODES.timeConservation,
        severity: 'blocking',
        item_keys: issue.item_ids,
        message: issue.message,
      });
    }
  }

  checked.push('engine-conflicts');
  const engineItems: PlanningItem[] = [...working.values()].map((item) => ({
    item_id: item.key,
    station_id: item.station_id,
    op_code: item.op_code,
    time_category: item.time_category,
    standard_time_s: Number(item.standard_time_s),
    station_order: Number(item.station_order),
    op_order: Number(item.op_order),
    parallel_group: item.parallel_group,
    wait_mode: item.wait_mode,
    walk_from_station_id: item.walk_from_station_id,
    walk_to_station_id: item.walk_to_station_id,
    operator_required: item.operator_required,
    source_actor_kind: item.source_actor_kind,
    station_operation_mode: item.station_operation_mode,
  }));
  const analysis = analyzeLineBalancePlan(context.stations, context.operators, engineItems, context.takt_s);
  const engineMap: Record<string, string> = {
    'operator-parallel-conflict': PROPOSAL_VIOLATION_CODES.operatorParallelConflict,
    'station-order-collision': PROPOSAL_VIOLATION_CODES.stationOrderCollision,
    'dependency-cycle': PROPOSAL_VIOLATION_CODES.dependencyCycle,
  };
  for (const issue of analysis.issues) {
    const code = engineMap[issue.code];
    if (!code) continue;
    pushUnique(violations, { code, severity: 'blocking', item_keys: issue.item_ids, message: issue.message });
  }

  checked.push('takt');
  for (const issue of validateTaktFeasibility({ takt_s: context.takt_s, line_bottleneck_s: analysis.line_bottleneck_s })) {
    pushUnique(violations, {
      code: PROPOSAL_VIOLATION_CODES.overTakt, severity: 'blocking', item_keys: [], message: issue.message,
    });
  }

  checked.push('scorecard');
  resultingItems = [...working.values()].map((item) => {
    const copy = { ...item } as Partial<WorkingItem>;
    delete copy.key;
    return copy as ProposalItem;
  });
  let scorecard: Scorecard | null = null;
  if (context.baseline_analysis) {
    const blockingCodes = [...new Set(violations.filter((row) => row.severity === 'blocking').map((row) => row.code))];
    scorecard = scoreLineBalancePlan({
      baseline: context.baseline_analysis,
      candidate: analysis,
      changed_item_count: affectedItemKeys.size,
      gate: { passed: blockingCodes.length === 0, codes: blockingCodes },
    });
    if (scorecard.passed_gate && scorecard.total < scorecard.reference_total - 0.01) {
      pushUnique(violations, {
        code: 'objective-regression',
        severity: 'flag',
        item_keys: [],
        message: `提案评分 ${scorecard.total} 低于基线参照 ${scorecard.reference_total}（瓶颈 ${scorecard.metrics.bottleneck.baseline}→${scorecard.metrics.bottleneck.candidate}s，SX ${scorecard.metrics.smoothness.baseline}→${scorecard.metrics.smoothness.candidate}），默认不勾选`,
      });
    }
  }

  const result = finish(normalized, dropped);
  result.scorecard = scorecard;
  return result;
}

function hasDuplicateSlot(working: Map<string, WorkingItem>, movedKeys: string[]): boolean {
  const bySlot = new Map<string, WorkingItem[]>();
  for (const item of working.values()) {
    const slot = `${item.station_id}\u0000${item.station_order}`;
    bySlot.set(slot, [...(bySlot.get(slot) ?? []), item]);
  }
  for (const rows of bySlot.values()) {
    if (rows.length < 2) continue;
    if (!rows.some((row) => movedKeys.includes(row.key))) continue;
    const groups = rows.map((row) => row.parallel_group ?? null);
    if (groups.some((group) => group === null) || new Set(groups).size > 1) return true;
  }
  return false;
}
