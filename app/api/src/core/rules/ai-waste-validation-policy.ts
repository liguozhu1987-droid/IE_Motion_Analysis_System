export type WasteValidationDisposition = 'reject' | 'review';
export type WasteEcrsAction = 'E' | 'C' | 'R' | 'S';

export const AI_WASTE_REVIEWABLE_RULES = [
  'W1.4', 'W1.5', 'W1.6', 'W2.1', 'W2.2', 'W3.1', 'W3.2', 'W3.4', 'W3.5',
] as const;

export interface AiWasteValidationPolicy {
  rv: string;
  thresholds: {
    findingEvidenceMinChars: number;
    anchorMinChars: number;
    issueTextMinChars: number;
    findingsPerTypeMax: number;
    findingsTotalMax: number;
    issuesPerElementMax: number;
    issuesTotalMax: number;
    issueElementsPerProblemRecommendedMax: number;
  };
  issueGranularity: {
    splitDimensions: string[];
  };
  va: {
    allowedEcrs: WasteEcrsAction[];
    actionTerms: Record<'E' | 'C' | 'R', string[]>;
    negationTerms: string[];
    negationWindowChars: number;
  };
  dispositions: Record<(typeof AI_WASTE_REVIEWABLE_RULES)[number], WasteValidationDisposition>;
}

export const FAIL_CLOSED_WASTE_VALIDATION_POLICY: AiWasteValidationPolicy = {
  rv: 'WVR1.2',
  thresholds: {
    findingEvidenceMinChars: 6,
    anchorMinChars: 6,
    issueTextMinChars: 8,
    findingsPerTypeMax: 10,
    findingsTotalMax: 30,
    issuesPerElementMax: 2,
    issuesTotalMax: 24,
    issueElementsPerProblemRecommendedMax: 3,
  },
  issueGranularity: {
    splitDimensions: ['物料对象', '起止位置', '方向/角度', '工序阶段', '作业条件', '改善措施'],
  },
  va: {
    allowedEcrs: ['S'],
    actionTerms: {
      E: ['取消', '删除', '免除', '省略', '免掉'],
      C: ['合并', '整合', '一次多件', '兼并'],
      R: ['重排', '调序', '移位', '并行', '调整顺序', '重新安排'],
    },
    negationTerms: ['不', '未', '无', '非', '禁止', '不得', '避免', '无需', '不能', '不可', '切勿', '拒绝', '不允许', '不要'],
    negationWindowChars: 12,
  },
  dispositions: {
    'W1.4': 'reject',
    'W1.5': 'reject',
    'W1.6': 'reject',
    'W2.1': 'reject',
    'W2.2': 'reject',
    'W3.1': 'reject',
    'W3.2': 'reject',
    'W3.4': 'reject',
    'W3.5': 'reject',
  },
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function assertBoundedInteger(
  value: unknown,
  name: string,
  min: number,
  max: number,
): asserts value is number {
  if (!Number.isInteger(value) || Number(value) < min || Number(value) > max) {
    throw new Error(`${name} 必须是 ${min}~${max} 的整数`);
  }
}

function assertTerms(value: unknown, name: string): asserts value is string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 40
    || value.some((term) => typeof term !== 'string' || !term.trim() || term.length > 40)) {
    throw new Error(`${name} 必须包含 1~40 个非空词条，单条不超过 40 字`);
  }
}

export function assertAiWasteValidationPolicy(value: unknown): asserts value is AiWasteValidationPolicy {
  if (!isRecord(value) || typeof value.rv !== 'string'
    || !/^WVR\d+\.\d+$/.test(value.rv) || value.rv.length > 11) {
    throw new Error('ai_waste_validation.rv 必须符合 WVRx.y 格式且不超过 11 个字符');
  }
  const thresholds = value.thresholds;
  if (!isRecord(thresholds)) throw new Error('ai_waste_validation.thresholds 缺失');
  assertBoundedInteger(thresholds.findingEvidenceMinChars, 'findingEvidenceMinChars', 1, 250);
  assertBoundedInteger(thresholds.anchorMinChars, 'anchorMinChars', 1, 30);
  assertBoundedInteger(thresholds.issueTextMinChars, 'issueTextMinChars', 1, 250);
  assertBoundedInteger(thresholds.findingsPerTypeMax, 'findingsPerTypeMax', 1, 30);
  assertBoundedInteger(thresholds.findingsTotalMax, 'findingsTotalMax', 1, 100);
  assertBoundedInteger(thresholds.issuesPerElementMax, 'issuesPerElementMax', 1, 20);
  assertBoundedInteger(thresholds.issuesTotalMax, 'issuesTotalMax', 1, 50);
  assertBoundedInteger(thresholds.issueElementsPerProblemRecommendedMax, 'issueElementsPerProblemRecommendedMax', 1, 10);
  const granularity = value.issueGranularity;
  if (!isRecord(granularity) || !Array.isArray(granularity.splitDimensions)
    || granularity.splitDimensions.length < 1 || granularity.splitDimensions.length > 10
    || granularity.splitDimensions.some((dimension) => typeof dimension !== 'string'
      || !dimension.trim() || dimension.length > 32 || /[\r\n]/.test(dimension))) {
    throw new Error('issueGranularity.splitDimensions 必须包含 1~10 个有效维度名称，每项不超过 32 个字符');
  }
  if (Number(thresholds.findingsPerTypeMax) > Number(thresholds.findingsTotalMax)) {
    throw new Error('findingsPerTypeMax 不能大于 findingsTotalMax');
  }

  const va = value.va;
  if (!isRecord(va) || !Array.isArray(va.allowedEcrs) || va.allowedEcrs.length === 0
    || va.allowedEcrs.some((action) => !['E', 'C', 'R', 'S'].includes(String(action)))) {
    throw new Error('va.allowedEcrs 必须至少包含一个 E/C/R/S 动作');
  }
  if (!isRecord(va.actionTerms)) throw new Error('va.actionTerms 缺失');
  for (const action of ['E', 'C', 'R'] as const) {
    assertTerms(va.actionTerms[action], `va.actionTerms.${action}`);
  }
  assertTerms(va.negationTerms, 'va.negationTerms');
  assertBoundedInteger(va.negationWindowChars, 'va.negationWindowChars', 1, 30);

  const dispositions = value.dispositions;
  if (!isRecord(dispositions)) throw new Error('ai_waste_validation.dispositions 缺失');
  for (const rule of AI_WASTE_REVIEWABLE_RULES) {
    if (dispositions[rule] !== 'reject' && dispositions[rule] !== 'review') {
      throw new Error(`${rule} 处置必须为 reject 或 review`);
    }
  }
}
