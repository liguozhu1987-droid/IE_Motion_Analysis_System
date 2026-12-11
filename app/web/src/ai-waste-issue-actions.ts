import type { AiWasteIssue } from './api';

export type BulkIssueAction = 'transfer' | 'confirm_and_transfer' | 'reject' | 'ignore';

export function bulkActionsForIssue(
  issue: Pick<AiWasteIssue, 'status' | 'requires_manual_review'>,
): BulkIssueAction[] {
  if (issue.status === '已复核') return ['transfer'];
  if (issue.status !== '待处理') return [];
  return issue.requires_manual_review
    ? ['confirm_and_transfer', 'reject']
    : ['transfer', 'ignore'];
}
