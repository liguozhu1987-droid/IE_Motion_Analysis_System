import { ConflictException } from '@nestjs/common';

export interface TaskRevisionDataCounts {
  elements: number;
  cycles: number;
  active_segments: number;
}

export function assertTaskRevisionUnsubmitted(version: number, counts: TaskRevisionDataCounts): void {
  if (counts.elements > 0 || counts.cycles > 0 || counts.active_segments > 0) {
    throw new ConflictException(
      `任务内 v${version} 已提交并封存只读；请开始复测新版本后再提交或改判。`,
    );
  }
}

export function assertTaskBaselineSelectionEditable(taskStatus: string): void {
  if (taskStatus !== 'draft') {
    throw new ConflictException('任务启动后分析基线已锁定，不能更换版本；请新建改善任务选择其他基线。');
  }
}
