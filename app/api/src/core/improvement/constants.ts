/**
 * 改善闭环统一领域常量（阶段 1 · 单一事实口径）。
 *
 * 目标：把散落在 ai-suggest / ai-waste / suggestions 三处的枚举与阈值收口成一份，
 * 后续 Case / Scoring / 审核 / 反馈都只依赖本文件。
 */

/** 机会生产者：rule=规则候选 / ai_suggest=AI 建议 / ai_waste=浪费识别 / manual=人工录入 */
export const CASE_PRODUCERS = ['rule', 'ai_suggest', 'ai_waste', 'manual'] as const;
export type CaseProducer = (typeof CASE_PRODUCERS)[number];

/** 要素来源线：mixed 仅 legacy 只读，不参与新 Case 的生成 */
export const ELEMENT_SOURCES = ['manual', 'ai_assisted'] as const;
export type ElementSource = (typeof ELEMENT_SOURCES)[number];

/** Case 决策状态机：pending → accepted | rejected | ignored（执行态在 t_improvement 上跟踪） */
export const CASE_STATUSES = ['pending', 'accepted', 'rejected', 'ignored'] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];

/** ECRS 手法（与 ecrsa_map.method 一致） */
export const ECRS_METHODS = ['E', 'C', 'R', 'S'] as const;
export type EcrsMethod = (typeof ECRS_METHODS)[number];

/** 动作经济原则（阶段 1 新增规则集 motion_economy 的编码） */
export const MOTION_ECONOMY = [
  { code: 'ME1', label: '双手同时开始/结束' },
  { code: 'ME2', label: '对称反向动作' },
  { code: 'ME3', label: '连续圆滑曲线' },
  { code: 'ME4', label: '利用重力/惯性' },
  { code: 'ME5', label: '正常作业范围' },
  { code: 'ME6', label: '固定位置·消除寻找' },
  { code: 'ME7', label: '治具/脚动替代手持' },
  { code: 'ME8', label: '节奏化/自动化' },
  { code: 'ME9', label: '减少视线移动' },
  { code: 'ME10', label: '合并/简化动作' },
] as const;

export const MOTION_ECONOMY_CODES = MOTION_ECONOMY.map((m) => m.code);

/** 结构化拒绝原因码（用户裁定 R1–R8） */
export const REJECT_REASON_CODES = ['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8'] as const;
export type RejectReasonCode = (typeof REJECT_REASON_CODES)[number];

export const REJECT_REASON_LABELS: Record<RejectReasonCode, string> = {
  R1: '证据不足',
  R2: '措施不可行',
  R3: '成本过高',
  R4: '影响品质',
  R5: '违反工艺/安全',
  R6: '已有措施',
  R7: '收益不实',
  R8: '其他',
};

/** AI 浪费识别专属反馈码；与 AI 建议的 R1–R8 分开聚合、分开注入。 */
export const AI_WASTE_REJECT_REASON_CODES = ['AW1', 'AW2', 'AW3', 'AW4', 'AW5', 'AW6', 'AW7', 'AW8'] as const;
export type AiWasteRejectReasonCode = (typeof AI_WASTE_REJECT_REASON_CODES)[number];

export const AI_WASTE_REJECT_REASON_LABELS: Record<AiWasteRejectReasonCode, string> = {
  AW1: '浪费类型误判',
  AW2: '证据不支持',
  AW3: '要素引用错误',
  AW4: 'VA/RNVA/NVA 分类不当',
  AW5: '循环或异常混淆',
  AW6: '改善方向不适用',
  AW7: '信息不足',
  AW8: '其他',
};

export const CASE_REJECT_REASON_CODES = [
  ...REJECT_REASON_CODES,
  ...AI_WASTE_REJECT_REASON_CODES,
] as const;

/**
 * 优先级模型版本：三套历史公式收敛为单一 ScoringService 后，
 * 用此字段标注 scoring 模型版本，避免跨版本混排比较。
 */
export const SCORING_MODEL_VERSION = 'SCORE-V1';

/** 分档阈值（与现规则建议 / AI 建议一致：P1≥60 / P2≥30 / P3<30） */
export const TIER = {
  P1: 60,
  P2: 30,
} as const;