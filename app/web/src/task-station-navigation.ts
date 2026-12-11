import type { Station, TaskDetail } from './api';

export interface TaskStationNavigationScope {
  taskId: string;
  taskNo: string;
  lineId: string;
  stationIds: ReadonlySet<string>;
  decomposedStationCount: number;
}

export function getTaskStationNavigationScopeKey(taskId: string, routePage: string): string {
  return taskId ? `${taskId}:${routePage}` : '';
}

export function buildTaskStationNavigationScope(task: TaskDetail): TaskStationNavigationScope {
  const activeLinks = task.stations.filter((link) => link.membership_status === 'active');
  return {
    taskId: task.task_id,
    taskNo: task.task_no,
    lineId: task.line_id,
    stationIds: new Set(activeLinks.map((link) => link.station_id)),
    decomposedStationCount: activeLinks.filter((link) => (link.analysis_revisions?.length ?? 0) > 0).length,
  };
}

export function filterStationsForTask(
  stations: Station[],
  scope: TaskStationNavigationScope,
): Station[] {
  return stations.filter((station) => scope.stationIds.has(station.station_id));
}
