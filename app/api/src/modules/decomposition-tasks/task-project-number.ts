/** Reserved in project_no_snapshot to distinguish an explicit exception from legacy null. */
export const NO_CMC_PROJECT = '__NO_CMC_PROJECT__';

const EMPTY_PROJECT_NUMBERS = new Set(['-', '待补充']);

export function resolveTaskProjectNumber(
  taskProjectNumber: string | null | undefined,
  lineProjectNumber: string | null | undefined,
): string | null {
  const taskProject = String(taskProjectNumber ?? '').trim();
  if (taskProject === NO_CMC_PROJECT) return null;

  for (const candidate of [taskProject, lineProjectNumber]) {
    const projectNumber = String(candidate ?? '').trim();
    if (projectNumber && projectNumber !== NO_CMC_PROJECT && !EMPTY_PROJECT_NUMBERS.has(projectNumber)) {
      return projectNumber;
    }
  }
  return null;
}
