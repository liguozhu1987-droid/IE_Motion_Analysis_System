import type { MotionClassificationThresholds } from './types';

export const DEFAULT_MOTION_CLASSIFICATION_THRESHOLDS: Readonly<MotionClassificationThresholds> = Object.freeze({
  deadSegCap: 3,
  stillPeak: 4.5,
  moveDisp: 0.045,
  inspectMinMs: 1500,
  inspectMaxEnergy: 9,
  actMinEnergy: 8,
  actMaxMs: 2500,
});

export const MOTION_CLASSIFICATION_THRESHOLD_FIELDS: {
  key: keyof MotionClassificationThresholds;
  label: string;
  min: number;
  max: number;
  step: number;
}[] = [
  { key: 'deadSegCap', label: '静置平均能量上限', min: 0.1, max: 255, step: 0.1 },
  { key: 'stillPeak', label: '静置峰值能量上限', min: 0.1, max: 255, step: 0.1 },
  { key: 'moveDisp', label: '移物质心位移阈值', min: 0.001, max: 1, step: 0.001 },
  { key: 'inspectMinMs', label: '目检最短时长（ms）', min: 100, max: 60000, step: 100 },
  { key: 'inspectMaxEnergy', label: '目检平均能量上限', min: 0.1, max: 255, step: 0.1 },
  { key: 'actMinEnergy', label: '装配平均能量下限', min: 0.1, max: 255, step: 0.1 },
  { key: 'actMaxMs', label: '装配最长时长（ms）', min: 100, max: 60000, step: 100 },
];

export interface MotionClassificationFeature {
  durMs: number;
  eMean: number;
  ePeak: number;
  disp: number;
  path: number;
}

export interface MotionClassification {
  type: string;
  basis: string;
  confAdj: number;
}

export function hasMotionAboveThreshold(
  feature: Pick<MotionClassificationFeature, 'eMean' | 'ePeak'>,
  thresholds: MotionClassificationThresholds,
): boolean {
  return feature.eMean > thresholds.deadSegCap || feature.ePeak > thresholds.stillPeak;
}

export function parseMotionClassificationThresholds(value: unknown): MotionClassificationThresholds | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const thresholds = {} as MotionClassificationThresholds;

  for (const field of MOTION_CLASSIFICATION_THRESHOLD_FIELDS) {
    const candidate = raw[field.key];
    if (typeof candidate !== 'number' || !Number.isFinite(candidate)
      || candidate < field.min || candidate > field.max) return null;
    if ((field.key === 'inspectMinMs' || field.key === 'actMaxMs') && !Number.isInteger(candidate)) return null;
    thresholds[field.key] = candidate;
  }
  return thresholds;
}

export function classifyMotionFeature(
  feature: MotionClassificationFeature,
  thresholds: MotionClassificationThresholds,
): MotionClassification {
  if (feature.eMean < thresholds.deadSegCap && feature.ePeak < thresholds.stillPeak) {
    return { type: '等待', basis: '整段能量≈静止', confAdj: 0.4 };
  }
  if (feature.disp >= thresholds.moveDisp) {
    return { type: '移物', basis: `质心位移 ${(feature.disp * 100).toFixed(0)}% 画面`, confAdj: 0.9 };
  }
  if (feature.durMs >= thresholds.inspectMinMs
    && feature.eMean < thresholds.inspectMaxEnergy && feature.disp < thresholds.moveDisp) {
    return { type: '目检', basis: `长时(${(feature.durMs / 1000).toFixed(1)}s)低幅`, confAdj: 0.75 };
  }
  if (feature.eMean >= thresholds.actMinEnergy
    && feature.durMs <= thresholds.actMaxMs && feature.disp < thresholds.moveDisp) {
    return { type: '装配', basis: '原地高能短动作', confAdj: 0.75 };
  }
  if (feature.disp >= thresholds.moveDisp * 0.5 || feature.path >= thresholds.moveDisp * 1.5) {
    return {
      type: '拿取',
      basis: `中等位移(净${(feature.disp * 100).toFixed(0)}%/路径${(feature.path * 100).toFixed(0)}%)`,
      confAdj: 0.85,
    };
  }
  return {
    type: '其他',
    basis: `运动学特征不典型(位移${(feature.disp * 100).toFixed(0)}%/能量${feature.eMean.toFixed(1)})`,
    confAdj: 0.85,
  };
}
