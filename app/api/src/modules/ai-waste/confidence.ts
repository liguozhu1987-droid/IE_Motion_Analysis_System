export type WasteConfidenceLevel = 'high' | 'medium' | 'low';

export interface WasteConfidence {
  level: WasteConfidenceLevel;
  label: '高置信' | '中置信' | '低置信';
  reasons: string[];
  calibration_status: 'not_calibrated' | 'insufficient_samples' | 'calibrating';
  calibration_sample_count: number;
  accepted_count: number;
  rejected_count: number;
  calibration_hint: string;
}

export interface WasteCalibrationRow {
  status: string;
  waste_type?: string | null;
}

export interface WasteCalibrationSummary {
  minimum_samples: number;
  by_waste_type: Record<string, {
    sample_count: number;
    accepted_count: number;
    rejected_count: number;
    status: 'insufficient_samples' | 'calibrating';
  }>;
  note: string;
}

export function buildWasteCalibrationSummary(
  rows: WasteCalibrationRow[],
  wasteTypes: string[],
  minimumSamples = 5,
): WasteCalibrationSummary {
  const byWasteType: WasteCalibrationSummary['by_waste_type'] = {};
  for (const wasteType of [...new Set(wasteTypes)].filter(Boolean).sort()) {
    const mine = rows.filter((row) =>
      row.waste_type === wasteType && (row.status === 'accepted' || row.status === 'rejected'));
    const acceptedCount = mine.filter((row) => row.status === 'accepted').length;
    const rejectedCount = mine.filter((row) => row.status === 'rejected').length;
    const sampleCount = acceptedCount + rejectedCount;
    byWasteType[wasteType] = {
      sample_count: sampleCount,
      accepted_count: acceptedCount,
      rejected_count: rejectedCount,
      status: sampleCount < minimumSamples ? 'insufficient_samples' : 'calibrating',
    };
  }
  return {
    minimum_samples: minimumSamples,
    by_waste_type: byWasteType,
    note: '审核信号不是模型准确率；忽略项不计入样本，漏报和现场金标准尚未标注。',
  };
}

export function deriveWasteConfidence(input: {
  origin?: string;
  evidenceAnchored: boolean;
  route?: 'finding' | 'pool';
  assessmentStatus?: string;
  validationHasHit?: boolean;
  cycleSampleCount?: number | null;
  requiredCycleCount?: number | null;
  calibration?: WasteCalibrationSummary['by_waste_type'][string];
}): WasteConfidence {
  const calibration = input.calibration;
  const calibrationStatus = !calibration
    ? 'not_calibrated'
    : calibration.status === 'insufficient_samples'
      ? 'insufficient_samples'
      : 'calibrating';
  const calibrationSampleCount = calibration?.sample_count ?? 0;
  const acceptedCount = calibration?.accepted_count ?? 0;
  const rejectedCount = calibration?.rejected_count ?? 0;
  const calibrationHint = calibrationStatus === 'calibrating'
    ? `已有 ${calibrationSampleCount} 条审核信号，可作为初步经验校准，不代表准确率`
    : calibrationStatus === 'insufficient_samples'
      ? `审核信号仅 ${calibrationSampleCount} 条，低于 5 条，尚未校准`
      : '尚无该浪费类型的审核信号，尚未校准';

  if (input.origin === 'manual') {
    return {
      level: 'low',
      label: '低置信',
      reasons: ['人工录入不是 AI 预测，不套用模型置信等级'],
      calibration_status: calibrationStatus,
      calibration_sample_count: calibrationSampleCount,
      accepted_count: acceptedCount,
      rejected_count: rejectedCount,
      calibration_hint: calibrationHint,
    };
  }

  const reasons: string[] = [];
  const cycleCount = Number(input.cycleSampleCount ?? 0);
  const requiredCount = Number(input.requiredCycleCount ?? 0);
  if (input.assessmentStatus === 'needs_confirmation') reasons.push('证据不足，需现场确认');
  if (!input.evidenceAnchored) reasons.push('缺少要素原文锚点');
  if (input.route === 'pool') reasons.push('浪费依据属于待标定观察项');
  if (input.validationHasHit) reasons.push('校验轨迹存在处置或降级');
  if (requiredCount > 0 && cycleCount < requiredCount) {
    reasons.push(`循环样本不足（${cycleCount}/${requiredCount}）`);
  }

  let level: WasteConfidenceLevel = 'high';
  if (input.assessmentStatus === 'needs_confirmation'
    || !input.evidenceAnchored
    || input.route === 'pool'
    || (requiredCount > 0 && cycleCount < requiredCount)) {
    level = 'low';
  } else if (input.validationHasHit) {
    level = 'medium';
  }

  if (level === 'high') reasons.push('证据锚点完整、规则路由明确、循环样本充分');

  return {
    level,
    label: level === 'high' ? '高置信' : level === 'medium' ? '中置信' : '低置信',
    reasons: reasons.length > 0 ? reasons : ['已通过证据与结构校验'],
    calibration_status: calibrationStatus,
    calibration_sample_count: calibrationSampleCount,
    accepted_count: acceptedCount,
    rejected_count: rejectedCount,
    calibration_hint: calibrationHint,
  };
}
