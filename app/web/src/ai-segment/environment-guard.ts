export interface MotionEnvironmentSample {
  meanLuminanceDelta: number;
  changedAreaRatio: number;
  changedTileRatio: number;
  dominantChangeDirectionRatio: number;
}

export interface MotionEnvironmentIssue {
  kind: 'lighting-change' | 'camera-shift';
  message: string;
}

/** Tune only after comparing labeled field clips for normal, lighting, and camera changes. */
export const PROVISIONAL_MOTION_ENVIRONMENT_LIMITS = {
  lightingLuminanceDelta: 12,
  lightingChangedAreaRatio: 0.55,
  lightingChangedTileRatio: 0.75,
  lightingDirectionRatio: 0.8,
  cameraChangedAreaRatio: 0.3,
  cameraChangedTileRatio: 0.75,
  cameraSustainedSamples: 3,
  cameraSevereChangedAreaRatio: 0.65,
  cameraSevereChangedTileRatio: 0.9,
} as const;

export function detectMotionEnvironmentIssue(
  samples: readonly MotionEnvironmentSample[],
): MotionEnvironmentIssue | null {
  const limits = PROVISIONAL_MOTION_ENVIRONMENT_LIMITS;
  const latest = samples[samples.length - 1];
  if (!latest) return null;

  const lightingChanged = samples.some((sample) =>
    Math.abs(sample.meanLuminanceDelta) >= limits.lightingLuminanceDelta
    && sample.changedAreaRatio >= limits.lightingChangedAreaRatio
    && sample.changedTileRatio >= limits.lightingChangedTileRatio
    && sample.dominantChangeDirectionRatio >= limits.lightingDirectionRatio);
  if (lightingChanged) {
    return {
      kind: 'lighting-change',
      message: '检测到操作区大范围亮度突变，疑似光照变化。已停止分析且未生成候选；请稳定光源后重新分析。',
    };
  }

  const cameraChanged = (sample: MotionEnvironmentSample) =>
    sample.changedAreaRatio >= limits.cameraChangedAreaRatio
    && sample.changedTileRatio >= limits.cameraChangedTileRatio
    && sample.dominantChangeDirectionRatio < limits.lightingDirectionRatio;
  const severeCameraChange = latest.changedAreaRatio >= limits.cameraSevereChangedAreaRatio
    && latest.changedTileRatio >= limits.cameraSevereChangedTileRatio
    && latest.dominantChangeDirectionRatio < limits.lightingDirectionRatio;
  if (severeCameraChange) {
    return {
      kind: 'camera-shift',
      message: '检测到操作区大范围变化，疑似机位漂移或遮挡。已停止分析且未生成候选；请固定机位、重新标定 ROI 后再分析。',
    };
  }

  const recent = samples.slice(-limits.cameraSustainedSamples);
  if (recent.length === limits.cameraSustainedSamples && recent.every(cameraChanged)) {
    return {
      kind: 'camera-shift',
      message: '检测到操作区多区域持续变化，疑似机位漂移。已停止分析且未生成候选；请固定机位、重新标定 ROI 后再分析。',
    };
  }
  return null;
}

export class MotionEnvironmentGuardError extends Error {
  readonly issue: MotionEnvironmentIssue;

  constructor(issue: MotionEnvironmentIssue) {
    super(issue.message);
    this.name = 'MotionEnvironmentGuardError';
    this.issue = issue;
  }
}
