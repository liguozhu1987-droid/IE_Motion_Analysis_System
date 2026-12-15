export type WorkbenchGuidanceStatus = 'invalid' | 'unknown' | 'insufficient' | 'met';
export type WorkbenchExperienceMode = 'efficient' | 'guided';
export const WORKBENCH_MODE_STORAGE_KEY = 'ie-workbench-experience-mode';

export interface WorkbenchModePreference {
  mode: WorkbenchExperienceMode;
  persistenceAvailable: boolean;
}

export function readWorkbenchModePreference(readStoredMode: () => string | null): WorkbenchModePreference {
  try {
    return {
      mode: readStoredMode() === 'guided' ? 'guided' : 'efficient',
      persistenceAvailable: true,
    };
  } catch {
    return { mode: 'efficient', persistenceAvailable: false };
  }
}

export function writeWorkbenchModePreference(
  mode: WorkbenchExperienceMode,
  writeStoredMode: (value: string) => void,
): boolean {
  try {
    writeStoredMode(mode);
    return true;
  } catch {
    return false;
  }
}

export interface WorkbenchGuidanceContext {
  canWrite: boolean;
  hasVideo: boolean;
  cycleCount: number;
  actionCount: number;
  sampleStatus: WorkbenchGuidanceStatus;
  sampleCount: number | null;
  requiredCount: number | null;
  remainingCount: number | null;
}

export interface WorkbenchGuidanceStep {
  step: number;
  totalSteps: 5;
  title: string;
  detail: string;
}

export function getWorkbenchGuidance(context: WorkbenchGuidanceContext): WorkbenchGuidanceStep {
  if (!context.canWrite) {
    return {
      step: 0,
      totalSteps: 5,
      title: '只读查看',
      detail: '当前账号没有分解编辑权限；可查看动作和循环，编辑需联系任务负责人。',
    };
  }
  if (!context.hasVideo) {
    return {
      step: 1,
      totalSteps: 5,
      title: '载入当前作业段的视频',
      detail: '先选择或载入本段的作业视频；不同视频的循环样本不要混在一起。',
    };
  }
  if (context.cycleCount === 0) {
    return {
      step: 2,
      totalSteps: 5,
      title: '标记第一遍作业的起点',
      detail: '播放到每遍作业都会经过的固定起始事件，暂停后展开循环面板并标记起点。',
    };
  }
  if (context.actionCount === 0) {
    return {
      step: 3,
      totalSteps: 5,
      title: '分解一个完整循环',
      detail: '按动作边界逐条新增或分割，先记录一遍完整作业；不必记快捷键。',
    };
  }
  if (context.sampleStatus === 'insufficient') {
    return {
      step: 4,
      totalSteps: 5,
      title: '补充有效循环样本',
      detail: `当前 ${context.sampleCount ?? 0}/${context.requiredCount ?? '—'} 个；再纳入 ${context.remainingCount ?? '—'} 个有效循环，并核对动作差异。`,
    };
  }
  if (context.sampleStatus === 'invalid') {
    return {
      step: 4,
      totalSteps: 5,
      title: '检查循环样本数',
      detail: '确认纳入实测的循环都有有效合格件数；未标记样本数须为非负整数。',
    };
  }
  if (context.sampleStatus === 'unknown') {
    return {
      step: 4,
      totalSteps: 5,
      title: '核对循环与样本',
      detail: '检查纳入实测状态和合格件数；当前规则门槛以提交校验结果为准。',
    };
  }
  return {
    step: 5,
    totalSteps: 5,
    title: '复核并提交',
    detail: '检查循环边界、件数和动作描述；确认后点击「提交分解」。',
  };
}
