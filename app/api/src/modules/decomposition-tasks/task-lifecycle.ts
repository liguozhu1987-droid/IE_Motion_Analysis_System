export type TaskLifecycleAction = 'start' | 'complete' | 'archive';

const TRANSITIONS: Record<TaskLifecycleAction, { from: string; to: string }> = {
  start: { from: 'draft', to: 'active' },
  complete: { from: 'active', to: 'closed' },
  archive: { from: 'closed', to: 'archived' },
};

export function taskTransition(current: string, action: TaskLifecycleAction) {
  const transition = TRANSITIONS[action];
  return current === transition.from ? transition : null;
}

export interface TaskCompletionCase {
  case_id: string;
  status: string;
  reject_reason?: string | null;
  decision_reason?: string | null;
  verified_at?: Date | string | null;
  improvement_status?: string | null;
}

export function taskCompletionBlockers(cases: TaskCompletionCase[]): string[] {
  const issues: string[] = [];
  for (const item of cases) {
    if (item.status === 'pending') {
      issues.push(`Case ${item.case_id} 尚未决策`);
    } else if (item.status === 'accepted') {
      if (!item.verified_at || item.improvement_status !== '已验证') {
        issues.push(`Case ${item.case_id} 尚未完成实施并验证`);
      }
    } else if (item.status === 'rejected') {
      if (!String(item.reject_reason ?? '').trim()) issues.push(`Case ${item.case_id} 缺少拒绝原因`);
    } else if (item.status === 'ignored') {
      if (!String(item.decision_reason ?? '').trim()) issues.push(`Case ${item.case_id} 缺少忽略原因`);
    } else {
      issues.push(`Case ${item.case_id} 状态「${item.status}」未被完成规则识别`);
    }
  }
  return issues;
}
