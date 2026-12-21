/**
 * 线平衡 AI 提案协议（LBP-PV1）。
 *
 * 纯类型与常量：不访问数据库、不调用 LLM。
 * 约束：提案只允许"编辑意图"（搬移/合并/拆分/并行/改派/删除建议），
 * 不允许出现任何工时数字与数据库实体字段（见 FORBIDDEN_OPERATION_FIELDS）。
 */

export const PROPOSAL_PROMPT_VERSION = 'LBP-PV1';

export const PROPOSAL_LIMITS = {
  max_operations: 40,
  max_group_items: 20,
  max_split_parts: 6,
  max_note_length: 200,
  max_summary_length: 200,
  max_why_length: 120,
} as const;

export type ProposalIntent = 'reduce_bottleneck' | 'improve_smoothness' | 'meet_takt' | 'minimal_change';
export type ProposalEcrsMethod = 'E' | 'C' | 'R' | 'S';

export const PROPOSAL_INTENTS: readonly ProposalIntent[] = [
  'reduce_bottleneck', 'improve_smoothness', 'meet_takt', 'minimal_change',
];

export interface ProposalTarget {
  station_id: string;
  op_code: string;
  station_order: number;
  op_order: number;
}

export type ProposalOperation =
  | { type: 'move_item'; item_key: string; target: ProposalTarget }
  | { type: 'move_group'; item_keys: string[]; target: ProposalTarget }
  | { type: 'reorder_station'; station_id: string; ordered_item_keys: string[] }
  | { type: 'assign_op'; item_key: string; op_code: string }
  | { type: 'merge_items'; item_keys: string[]; label: string }
  | { type: 'split_item'; item_key: string; part_count: number }
  | { type: 'set_parallel'; item_keys: string[]; parallel_group: string }
  | { type: 'unset_parallel'; item_keys: string[] }
  | { type: 'remove_item'; item_key: string; reason_text: string }
  | { type: 'add_note'; item_key?: string; note: string };

export type ProposalOperationType = ProposalOperation['type'];

export interface ProposalEcrsNote {
  method: ProposalEcrsMethod;
  targets: string[];
  why: string;
}

export interface LineBalanceProposal {
  proposal_id: string;
  plan_id: string;
  baseline_version_no: number;
  prompt_version?: string;
  model?: string;
  intent: ProposalIntent;
  summary?: string;
  operations: ProposalOperation[];
  ecrs_notes?: ProposalEcrsNote[];
  risks?: string[];
}

/** 作业寻址：跨克隆稳定键 / 手工新增作业的本地键。 */
export function proposalItemKey(item: {
  item_id: string;
  source_element_id?: string | null;
  time_category?: string | null;
}): string {
  return item.source_element_id
    ? `src:${item.source_element_id}:${item.time_category ?? ''}`
    : `id:${item.item_id}`;
}

export const ITEM_KEY_PATTERN = '^(src:[^:]+:(work|walk|wait|machine)|id:[A-Za-z0-9-]+)$';

/** 操作对象里禁止出现的字段（工时数字 / 数据库实体 / SQL）。 */
export const FORBIDDEN_OPERATION_FIELDS: readonly string[] = [
  'standard_time_s', 'source_std_time_s', 'std_time_s', 'machine_time_s', 'equipment_time_s',
  'work_time_s', 'walk_time_s', 'wait_time_s', 'cycle_time_s', 'takt_s',
  'price', 'amount', 'cost', 'annual_yuan',
  'tenant_id', 'task_id', 'plan_id', 'item_id', 'station_uuid',
  'status', 'created_by', 'updated_by', 'version_no',
  'sql', 'ddl', 'table', 'column',
];

/** 每种操作允许的字段（严格模式：多一个即 schema 违规）。 */
export const OPERATION_FIELDS: Record<ProposalOperationType, readonly string[]> = {
  move_item: ['type', 'item_key', 'target'],
  move_group: ['type', 'item_keys', 'target'],
  reorder_station: ['type', 'station_id', 'ordered_item_keys'],
  assign_op: ['type', 'item_key', 'op_code'],
  merge_items: ['type', 'item_keys', 'label'],
  split_item: ['type', 'item_key', 'part_count'],
  set_parallel: ['type', 'item_keys', 'parallel_group'],
  unset_parallel: ['type', 'item_keys'],
  remove_item: ['type', 'item_key', 'reason_text'],
  add_note: ['type', 'item_key', 'note'],
};

export const OPERATION_TYPES = Object.keys(OPERATION_FIELDS) as ProposalOperationType[];

/**
 * 与设计文档 §1.3 对齐的 strict JSON Schema。
 * 供后续 LlmGateway `responseFormat: { type: 'json_schema', strict: true }` 直接使用。
 */
export const LINE_BALANCE_PROPOSAL_SCHEMA: Record<string, unknown> = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  title: 'LineBalanceProposal',
  type: 'object',
  additionalProperties: false,
  required: ['proposal_id', 'plan_id', 'baseline_version_no', 'intent', 'operations'],
  properties: {
    proposal_id: { type: 'string', format: 'uuid' },
    plan_id: { type: 'string', format: 'uuid' },
    baseline_version_no: { type: 'integer', minimum: 1 },
    prompt_version: { type: 'string', maxLength: 32 },
    model: { type: 'string', maxLength: 64 },
    intent: { enum: [...PROPOSAL_INTENTS] },
    summary: { type: 'string', maxLength: PROPOSAL_LIMITS.max_summary_length },
    operations: {
      type: 'array',
      minItems: 1,
      maxItems: PROPOSAL_LIMITS.max_operations,
      items: {
        oneOf: [
          {
            type: 'object',
            additionalProperties: false,
            required: ['type', 'item_key', 'target'],
            properties: {
              type: { const: 'move_item' },
              item_key: { type: 'string', pattern: ITEM_KEY_PATTERN },
              target: { $ref: '#/$defs/target' },
            },
          },
          {
            type: 'object',
            additionalProperties: false,
            required: ['type', 'item_keys', 'target'],
            properties: {
              type: { const: 'move_group' },
              item_keys: {
                type: 'array', minItems: 2, maxItems: PROPOSAL_LIMITS.max_group_items, items: { type: 'string' },
              },
              target: { $ref: '#/$defs/target' },
            },
          },
          {
            type: 'object',
            additionalProperties: false,
            required: ['type', 'station_id', 'ordered_item_keys'],
            properties: {
              type: { const: 'reorder_station' },
              station_id: { type: 'string' },
              ordered_item_keys: {
                type: 'array', minItems: 1, maxItems: 60, items: { type: 'string' },
              },
            },
          },
          {
            type: 'object',
            additionalProperties: false,
            required: ['type', 'item_key', 'op_code'],
            properties: {
              type: { const: 'assign_op' },
              item_key: { type: 'string' },
              op_code: { type: 'string', maxLength: 16 },
            },
          },
          {
            type: 'object',
            additionalProperties: false,
            required: ['type', 'item_keys', 'label'],
            properties: {
              type: { const: 'merge_items' },
              item_keys: {
                type: 'array', minItems: 2, maxItems: 10, items: { type: 'string' },
              },
              label: { type: 'string', maxLength: 120 },
            },
          },
          {
            type: 'object',
            additionalProperties: false,
            required: ['type', 'item_key', 'part_count'],
            properties: {
              type: { const: 'split_item' },
              item_key: { type: 'string' },
              part_count: { type: 'integer', minimum: 2, maximum: PROPOSAL_LIMITS.max_split_parts },
            },
          },
          {
            type: 'object',
            additionalProperties: false,
            required: ['type', 'item_keys', 'parallel_group'],
            properties: {
              type: { const: 'set_parallel' },
              item_keys: {
                type: 'array', minItems: 2, maxItems: 10, items: { type: 'string' },
              },
              parallel_group: { type: 'string', maxLength: 32 },
            },
          },
          {
            type: 'object',
            additionalProperties: false,
            required: ['type', 'item_keys'],
            properties: {
              type: { const: 'unset_parallel' },
              item_keys: {
                type: 'array', minItems: 1, maxItems: 10, items: { type: 'string' },
              },
            },
          },
          {
            type: 'object',
            additionalProperties: false,
            required: ['type', 'item_key', 'reason_text'],
            properties: {
              type: { const: 'remove_item' },
              item_key: { type: 'string' },
              reason_text: { type: 'string', maxLength: PROPOSAL_LIMITS.max_note_length },
            },
          },
          {
            type: 'object',
            additionalProperties: false,
            required: ['type', 'note'],
            properties: {
              type: { const: 'add_note' },
              item_key: { type: 'string' },
              note: { type: 'string', maxLength: PROPOSAL_LIMITS.max_note_length },
            },
          },
        ],
      },
    },
    ecrs_notes: {
      type: 'array',
      maxItems: PROPOSAL_LIMITS.max_operations,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['method', 'targets', 'why'],
        properties: {
          method: { enum: ['E', 'C', 'R', 'S'] },
          targets: { type: 'array', maxItems: PROPOSAL_LIMITS.max_group_items, items: { type: 'string' } },
          why: { type: 'string', maxLength: PROPOSAL_LIMITS.max_why_length },
        },
      },
    },
    risks: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: PROPOSAL_LIMITS.max_why_length } },
  },
  $defs: {
    target: {
      type: 'object',
      additionalProperties: false,
      required: ['station_id', 'op_code', 'station_order', 'op_order'],
      properties: {
        station_id: { type: 'string' },
        op_code: { type: 'string', maxLength: 16 },
        station_order: { type: 'integer', minimum: 1, maximum: 999 },
        op_order: { type: 'integer', minimum: 1, maximum: 999 },
      },
    },
  },
};