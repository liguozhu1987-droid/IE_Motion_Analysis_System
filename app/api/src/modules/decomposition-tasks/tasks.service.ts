import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, IsNull } from 'typeorm';
import { randomUUID } from 'node:crypto';
import { RulesService } from '../../core/rules/rules.service';
import { BaseRepository } from '../../core/database/base.repository';
import { AuditLog } from '../../entities/audit-log.entity';
import { AiTask } from '../../entities/ai-task.entity';
import { BatchExportRecord } from '../../entities/batch-export-record.entity';
import { DecompositionTask } from '../../entities/decomposition-task.entity';
import { TaskStation } from '../../entities/task-station.entity';
import { TaskMember } from '../../entities/task-member.entity';
import { User } from '../../entities/user.entity';
import { Element } from '../../entities/element.entity';
import { CycleObservation } from '../../entities/cycle-observation.entity';
import { DecompositionSegment } from '../../entities/decomposition-segment.entity';
import { Improvement } from '../../entities/improvement.entity';
import { ImprovementCase } from '../../entities/improvement-case.entity';
import { Line } from '../../entities/line.entity';
import { Station } from '../../entities/station.entity';
import { AiSuggestionBatch } from '../ai-suggest/entities/ai-suggestion-batch.entity';
import { AiWasteBatch } from '../ai-waste/entities/ai-waste-batch.entity';
import { AiWasteAnalysisSet } from '../ai-waste/entities/ai-waste-analysis-set.entity';
import { AiWasteFinding } from '../ai-waste/entities/ai-waste-finding.entity';
import { AiWasteIssue } from '../ai-waste/entities/ai-waste-issue.entity';
import { StationsService } from '../stations/stations.service';
import { AuthUser } from '../../auth/auth-user.interface';
import { AddStationsDto, AddTaskMemberDto, CloneElementsDto, CreateTaskDto, ListTasksDto, SelectAnalysisVersionDto, TaskMemberCandidatesDto, TaskMemberRoleDto, TransferTaskOwnerDto, UpdateTaskStationOperationModeDto, WithdrawStationDto } from './tasks.dto';
import { assertTaskOperable, findReadableTask } from '../../core/task-scope/task-scope';
import { hasFullAccess } from '../../rbac/full-access';
import { taskElementId } from '../../core/shared/util';
import { taskCompletionBlockers, taskTransition, TaskLifecycleAction } from './task-lifecycle';
import { NO_CMC_PROJECT } from './task-project-number';
import { computeCycleMetrics, periodicUnitStandardTime, type StationOperationMode } from '../elements/cycle-metrics';
import { aggregateStationSegments } from '../elements/segment-metrics';
import { loadCycleTemplateActions } from '../elements/cycle-template-actions';
import { validateElementsForOperationMode } from '../elements/validation';
import { assertTaskBaselineSelectionEditable } from '../elements/task-revision-guard';

class TaskRepository extends BaseRepository<DecompositionTask> {
  protected entityTarget() { return DecompositionTask; }
}
class TaskStationRepository extends BaseRepository<TaskStation> {
  protected entityTarget() { return TaskStation; }
}

interface TaskTodoItem {
  kind: string;
  label: string;
  count?: number;
  due_date?: string | null;
  href: string;
}

interface TaskProgress {
  decomposed_station_count?: number;
  pending_case_count?: number;
  earliest_case_due?: string | null;
  todo_items?: TaskTodoItem[];
}

/** DATE 列在 mssql 读回 Date、sqlite 读回 string —— 统一成 YYYY-MM-DD */
export const isoDate = (v: unknown): string => {
  if (!v) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
};

/**
 * 分解任务服务（Phase 2 / 定稿 §3.1–§3.8）。
 *
 * 纪律：
 *  - 所有查询带 tenant_id（BaseRepository 自动注入 + 显式复核），任务不可跨租户可见；
 *  - 工位级仍走 StationsService.filterVisible / assertReadable（ACL ∪ data_scope 四并集），
 *    不因任务实体绕过既有权限收口；不可见工位既不进任务也不进导出文件；
 *  - 任务号 DT-{YYYY}-{NNN} 租户内唯一、不可变；DB 唯一索引兜底并发撞号；
 *  - 归档任务（legacy/archived）可读可导出，但不允许再纳入工位或复制要素（归档只读）。
 */
@Injectable()
export class TasksService {
  private readonly log = new Logger(TasksService.name);
  private readonly tasks: TaskRepository;
  private readonly links: TaskStationRepository;

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly stations: StationsService,
    private readonly rules: RulesService,
  ) {
    this.tasks = new TaskRepository(ds);
    this.links = new TaskStationRepository(ds);
  }

  private taskDto(
    t: DecompositionTask,
    stationCount: number,
    user: AuthUser,
    memberRole: string | null = null,
    progress: TaskProgress = {},
    lastActivityAt: Date | string | null = null,
  ) {
    return {
      task_id: t.task_id,
      task_no: t.task_no,
      line_id: t.line_id,
      name: t.name,
      round_type: t.round_type,
      round_no: Number(t.round_no),
      period_start: isoDate(t.period_start),
      period_end: isoDate(t.period_end),
      status: t.status,
      baseline_task_id: t.baseline_task_id ?? null,
      project_id: t.project_id ?? null,
      project_no_snapshot: t.project_no_snapshot === NO_CMC_PROJECT ? null : t.project_no_snapshot ?? null,
      no_project: t.project_no_snapshot === NO_CMC_PROJECT,
      rule_versions: t.rule_versions ?? null,
      created_by: t.created_by ?? null,
      created_at: t.created_at,
      last_activity_at: lastActivityAt ?? t.created_at,
      owner_user_id: t.owner_user_id ?? null,
      station_count: stationCount,
      is_legacy: t.round_type === 'legacy',
      is_owner: t.owner_user_id === user.userId,
      is_creator: t.created_by === user.username,
      member_role: memberRole,
      can_manage_task: t.owner_user_id === user.userId || hasFullAccess(user.roles),
      can_operate_task: t.owner_user_id === user.userId || memberRole === 'operator' || hasFullAccess(user.roles),
      can_transfer_owner: hasFullAccess(user.roles),
      ...progress,
    };
  }

  private async audit(
    manager: EntityManager,
    user: AuthUser,
    taskId: string,
    action: string,
    entity: string,
    entityId: string,
    before: unknown,
    after: unknown,
  ) {
    await manager.getRepository(AuditLog).save({
      log_id: randomUUID(),
      tenant_id: user.tenantId,
      user_id: user.userId,
      username: user.username,
      task_id: taskId,
      action,
      entity,
      entity_id: entityId,
      before_json: before === null ? null : JSON.stringify(before),
      after_json: after === null ? null : JSON.stringify(after),
      ip: null,
    });
  }

  private assertEditableTask(task: DecompositionTask) {
    if (task.round_type === 'legacy' || !['draft', 'active'].includes(task.status)) {
      throw new ConflictException('只有草稿或进行中的任务可修改');
    }
  }

  /** 任务级可读性：租户一致 + 存在；不回显他租户任务的存在性 */
  async assertTaskReadable(taskId: string, user: AuthUser): Promise<DecompositionTask> {
    // Phase 3：与 TaskScopeService 共用 findReadableTask，保证「同租户 + 404」是唯一口径
    return findReadableTask(this.ds, taskId, user);
  }

  private async assertTaskManager(taskId: string, user: AuthUser): Promise<DecompositionTask> {
    const task = await this.assertTaskReadable(taskId, user);
    if (task.owner_user_id !== user.userId && !hasFullAccess(user.roles)) {
      throw new ForbiddenException('只有任务负责人或管理员可以管理任务');
    }
    return task;
  }

  private async assertTaskOperator(taskId: string, user: AuthUser): Promise<DecompositionTask> {
    return assertTaskOperable(this.ds, taskId, user);
  }

  async list(q: ListTasksDto, user: AuthUser) {
    const page = q.page ?? 1;
    const limit = Math.min(q.limit ?? 50, 100);
    /* Phase 3 #107：station_id 过滤 = 只列包含该工位的任务（t_task_station 成员，租户内）。
       零成员直接返回空集，避免 where.task_id = In([]) 生成非法 SQL。 */
    let memberOf: string[] | null = null;
    if (q.station_id) {
      const links = await this.ds.getRepository(TaskStation)
        .find({ where: { tenant_id: user.tenantId, station_id: q.station_id } as any });
      memberOf = links.map((l) => l.task_id);
      if (memberOf.length === 0) return { items: [], total: 0, page, limit };
    }
    const scope = q.scope ?? 'all';
    let visibleIds: string[] | null = null;
    if (scope === 'owned') {
      const [owned, created] = await Promise.all([
        this.ds.getRepository(DecompositionTask).find({
          select: ['task_id'],
          where: { tenant_id: user.tenantId, owner_user_id: user.userId },
        } as any),
        this.ds.getRepository(DecompositionTask).find({
          select: ['task_id'],
          where: { tenant_id: user.tenantId, created_by: user.username },
        } as any),
      ]);
      visibleIds = [...new Set([...owned, ...created].map((task) => task.task_id))];
    } else if (scope === 'participating') {
      visibleIds = (await this.ds.getRepository(TaskMember).find({
        select: ['task_id'],
        where: { tenant_id: user.tenantId, user_id: user.userId, status: 'active' },
      } as any)).map((member) => member.task_id);
    } else if (!hasFullAccess(user.roles)) {
      const [owned, created, memberships, legacy] = await Promise.all([
        this.ds.getRepository(DecompositionTask).find({
          select: ['task_id'],
          where: { tenant_id: user.tenantId, owner_user_id: user.userId },
        } as any),
        this.ds.getRepository(DecompositionTask).find({
          select: ['task_id'],
          where: { tenant_id: user.tenantId, created_by: user.username },
        } as any),
        this.ds.getRepository(TaskMember).find({
          select: ['task_id'],
          where: { tenant_id: user.tenantId, user_id: user.userId, status: 'active' },
        } as any),
        this.ds.getRepository(DecompositionTask).find({
          select: ['task_id'],
          where: { tenant_id: user.tenantId, round_type: 'legacy' },
        } as any),
      ]);
      visibleIds = [...new Set([...owned, ...created, ...memberships, ...legacy].map((row) => row.task_id))];
    }
    const allowedIds = visibleIds === null ? null : new Set(visibleIds);
    if (allowedIds && allowedIds.size === 0) return { items: [], total: 0, page, limit };
    if (memberOf && memberOf.length === 0) return { items: [], total: 0, page, limit };
    const qb = this.ds.getRepository(DecompositionTask).createQueryBuilder('task')
      .where('task.tenant_id = :tenantId', { tenantId: user.tenantId });
    if (q.line_id) qb.andWhere('task.line_id = :lineId', { lineId: q.line_id });
    if (q.project_id) qb.andWhere('task.project_id = :projectId', { projectId: q.project_id });
    if (q.status) qb.andWhere('task.status = :status', { status: q.status });
    if (q.q?.trim()) {
      const search = `%${q.q.trim()}%`;
      qb.andWhere('(task.task_no LIKE :search OR task.name LIKE :search)', { search });
    }
    if (allowedIds) qb.andWhere('task.task_id IN (:...visibleIds)', { visibleIds: [...allowedIds] });
    if (memberOf) qb.andWhere('task.task_id IN (:...stationTaskIds)', { stationTaskIds: memberOf });
    qb.leftJoin(
      (subQuery) => subQuery
        .select('activity.task_id', 'task_id')
        .addSelect('MAX(activity.created_at)', 'activity_at')
        .from(AuditLog, 'activity')
        .where('activity.tenant_id = :activityTenantId', { activityTenantId: user.tenantId })
        .andWhere('activity.task_id IS NOT NULL')
        .groupBy('activity.task_id'),
      'audit_activity',
      'audit_activity.task_id = task.task_id',
    ).leftJoin(
      (subQuery) => subQuery
        .select('activity.task_id', 'task_id')
        .addSelect('MAX(activity.created_at)', 'activity_at')
        .from(Element, 'activity')
        .where('activity.tenant_id = :elementTenantId', { elementTenantId: user.tenantId })
        .groupBy('activity.task_id'),
      'element_activity',
      'element_activity.task_id = task.task_id',
    );
    const activityOrder = `CASE
      WHEN COALESCE(audit_activity.activity_at, task.created_at) >= COALESCE(element_activity.activity_at, task.created_at)
      THEN COALESCE(audit_activity.activity_at, task.created_at)
      ELSE COALESCE(element_activity.activity_at, task.created_at)
    END`;
    const [rows, total] = await qb
      .addSelect(activityOrder, 'last_activity_at')
      .orderBy('last_activity_at', 'DESC')
      .addOrderBy('task.created_at', 'DESC')
      .addOrderBy('task.task_id', 'ASC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();
    const links = rows.length
      ? await this.ds.getRepository(TaskStation).find({
        where: { tenant_id: user.tenantId, task_id: In(rows.map((r) => r.task_id)), membership_status: 'active' },
      } as any)
      : [];
    const stationIds = [...new Set(links.map((link) => link.station_id))];
    const candidates = stationIds.length
      ? await this.ds.getRepository(Station).find({ where: { tenant_id: user.tenantId, station_id: In(stationIds) } as any })
      : [];
    const visible = await this.stations.filterVisible(candidates as any, user.userId, user.roles, user.dataScope, user.tenantId);
    const taskScopedIds = new Set(links
      .filter((link) => rows.some((task) => task.task_id === link.task_id && task.round_type !== 'legacy'))
      .map((link) => String(link.station_id)));
    const visibleStationIds = new Set([
      ...visible.map((station: any) => String(station.station_id)),
      ...taskScopedIds,
    ]);
    const countBy = new Map<string, number>();
    for (const link of links) {
      if (visibleStationIds.has(String(link.station_id))) {
        countBy.set(link.task_id, (countBy.get(link.task_id) ?? 0) + 1);
      }
    }
    const visibleLinks = links.filter((link) => visibleStationIds.has(String(link.station_id)));
    const taskIds = rows.map((row) => row.task_id);
    const accessibleStationIds = [...visibleStationIds];
    const elementRows = taskIds.length && accessibleStationIds.length
      ? await this.ds.getRepository(Element).createQueryBuilder('element')
        .select('element.task_id', 'task_id')
        .addSelect('element.station_id', 'station_id')
        .addSelect('element.bol_version', 'bol_version')
        .addSelect('COUNT(*)', 'element_count')
        .addSelect('MAX(element.created_at)', 'latest_element_at')
        .where('element.tenant_id = :tenantId', { tenantId: user.tenantId })
        .andWhere('element.task_id IN (:...taskIds)', { taskIds })
        .andWhere('element.station_id IN (:...stationIds)', { stationIds: accessibleStationIds })
        .groupBy('element.task_id')
        .addGroupBy('element.station_id')
        .addGroupBy('element.bol_version')
        .getRawMany<{
          task_id: string;
          station_id: string;
          bol_version: string | number;
          element_count: string | number;
          latest_element_at: Date | string | null;
        }>()
      : [];
    const latestActivityByTask = new Map<string, Date | string>();
    const includeLatestActivity = (taskId: string, value: Date | string | null | undefined) => {
      if (!value) return;
      const timestamp = value instanceof Date ? value.getTime() : Date.parse(String(value));
      const current = latestActivityByTask.get(taskId);
      const currentTimestamp = current instanceof Date ? current.getTime() : Date.parse(String(current ?? ''));
      if (Number.isFinite(timestamp) && (!Number.isFinite(currentTimestamp) || timestamp > currentTimestamp)) {
        latestActivityByTask.set(taskId, value);
      }
    };
    for (const task of rows) includeLatestActivity(task.task_id, task.created_at);
    for (const row of elementRows) includeLatestActivity(row.task_id, row.latest_element_at);
    const taskActivityRows = taskIds.length
      ? await this.ds.getRepository(AuditLog).createQueryBuilder('activity')
        .select('activity.task_id', 'task_id')
        .addSelect('MAX(activity.created_at)', 'activity_at')
        .where('activity.tenant_id = :tenantId', { tenantId: user.tenantId })
        .andWhere('activity.task_id IN (:...taskIds)', { taskIds })
        .groupBy('activity.task_id')
        .getRawMany<{ task_id: string; activity_at: Date | string | null }>()
      : [];
    for (const row of taskActivityRows) includeLatestActivity(row.task_id, row.activity_at);
    const elementCountByLink = new Map(elementRows.map((row) => [
      `${row.task_id}:${row.station_id}:${Number(row.bol_version)}`,
      Number(row.element_count),
    ]));
    const pendingCases = taskIds.length && accessibleStationIds.length
      ? await this.ds.getRepository(ImprovementCase).createQueryBuilder('ic')
        .select('ic.task_id', 'task_id')
        .addSelect('ic.station_id', 'station_id')
        .addSelect('COUNT(*)', 'pending_count')
        .addSelect('MIN(ic.due)', 'earliest_due')
        .where('ic.tenant_id = :tenantId', { tenantId: user.tenantId })
        .andWhere('ic.task_id IN (:...taskIds)', { taskIds })
        .andWhere('ic.station_id IN (:...stationIds)', { stationIds: accessibleStationIds })
        .andWhere('ic.status = :status', { status: 'pending' })
        .groupBy('ic.task_id')
        .addGroupBy('ic.station_id')
        .getRawMany<{ task_id: string; station_id: string; pending_count: string | number; earliest_due: Date | string | null }>()
      : [];
    const casesByTask = new Map<string, typeof pendingCases>();
    for (const row of pendingCases) {
      casesByTask.set(row.task_id, [...(casesByTask.get(row.task_id) ?? []), row]);
    }
    const memberRows = rows.length ? await this.ds.getRepository(TaskMember).find({
      where: { tenant_id: user.tenantId, user_id: user.userId, status: 'active', task_id: In(rows.map((r) => r.task_id)) },
    } as any) : [];
    const roleByTask = new Map(memberRows.map((member) => [member.task_id, member.member_role]));
    const items = rows.map((task) => {
      const taskLinks = visibleLinks.filter((link) => link.task_id === task.task_id);
      const undecomposed = taskLinks.filter((link) =>
        !elementCountByLink.get(`${link.task_id}:${link.station_id}:${Number(link.bol_version)}`));
      const taskCases = casesByTask.get(task.task_id) ?? [];
      const pendingCaseCount = taskCases.reduce((sum, row) => sum + Number(row.pending_count), 0);
      const role = roleByTask.get(task.task_id) ?? null;
      const canManage = task.owner_user_id === user.userId || hasFullAccess(user.roles);
      const canOperate = canManage || role === 'operator';
      const todoItems: { kind: string; label: string; count?: number; due_date?: string | null; href: string }[] = [];
      const taskHref = `#/tasks/${encodeURIComponent(task.task_id)}`;
      const caseDueDate = (due: Date | string | null) => due
        ? due instanceof Date ? due.toISOString().slice(0, 10) : String(due).slice(0, 10)
        : null;
      const orderedCases = taskCases.slice().sort((a, b) =>
        Date.parse(caseDueDate(a.earliest_due) ?? '9999-12-31')
        - Date.parse(caseDueDate(b.earliest_due) ?? '9999-12-31'));
      if (task.status === 'draft' && canManage) {
        todoItems.push({ kind: 'start_task', label: '检查任务并启动', href: taskHref });
      } else if (task.status === 'active') {
        if (taskLinks.length === 0) {
          todoItems.push({
            kind: 'add_stations',
            label: canManage ? '纳入工位或检查工位访问' : '检查可访问工位或联系负责人',
            href: taskHref,
          });
        } else if (undecomposed.length > 0) {
          todoItems.push({
            kind: 'decompose',
            label: canOperate ? '完成工位分解' : '查看工位分解',
            count: undecomposed.length,
            href: taskHref,
          });
        }
        if (pendingCaseCount > 0 && orderedCases[0]) {
          todoItems.push({
            kind: 'review_cases',
            label: '查看待审改善项',
            count: pendingCaseCount,
            due_date: caseDueDate(orderedCases[0].earliest_due),
            href: taskHref,
          });
        }
        if (taskLinks.length > 0 && undecomposed.length === 0 && pendingCaseCount === 0) {
          todoItems.push({
            kind: 'analysis',
            label: '查看任务分析',
            href: taskHref,
          });
        }
      }
      return this.taskDto(task, countBy.get(task.task_id) ?? 0, user, role, {
        decomposed_station_count: taskLinks.length - undecomposed.length,
        pending_case_count: pendingCaseCount,
        earliest_case_due: caseDueDate(orderedCases[0]?.earliest_due ?? null),
        todo_items: todoItems,
      }, latestActivityByTask.get(task.task_id) ?? task.created_at);
    });
    return { items, total, page, limit };
  }

  async workbench(q: ListTasksDto, user: AuthUser) {
    const result = await this.list({ ...q, scope: q.scope ?? 'owned' }, user);
    const activeCount = result.items.filter((task) => task.status === 'active').length;
    const draftCount = result.items.filter((task) => task.status === 'draft').length;
    const todoCount = result.items.reduce((sum, task) => sum + (task.todo_items?.length ?? 0), 0);
    return {
      ...result,
      summary: {
        task_count: result.total,
        active_count_on_page: activeCount,
        draft_count_on_page: draftCount,
        todo_count_on_page: todoCount,
      },
    };
  }

  async stationCandidates(lineId: string, user: AuthUser, taskId?: string) {
    const normalizedLineId = String(lineId ?? '').trim();
    if (!normalizedLineId || normalizedLineId.length > 32) {
      throw new BadRequestException('必须提供有效的产线 line_id');
    }
    if (taskId) {
      const task = await this.assertTaskManager(taskId, user);
      this.assertEditableTask(task);
      if (String(task.line_id) !== normalizedLineId) {
        throw new BadRequestException(`任务 ${task.task_no} 不属于产线 ${normalizedLineId}`);
      }
    }
    const rows = await this.ds.getRepository(Station).find({
      where: { tenant_id: user.tenantId, line_id: normalizedLineId } as any,
      order: { station_code: 'ASC' },
    });
    return rows.map((station) => ({
      station_id: station.station_id,
      station_code: station.station_code,
      line_id: station.line_id,
      name: station.name,
      tt: station.tt,
      version: station.version,
    }));
  }

  async detail(taskId: string, user: AuthUser) {
    const t = await this.assertTaskReadable(taskId, user);
    const allLinks = await this.links.find({ task_id: taskId, tenant_id: user.tenantId }, { order: { seq_no: 'ASC' } });
    const myMember = await this.ds.getRepository(TaskMember).findOne({
      where: { task_id: taskId, user_id: user.userId, tenant_id: user.tenantId, status: 'active' },
    } as any);
    const canReadAllTaskStations = hasFullAccess(user.roles)
      || t.owner_user_id === user.userId
      || myMember?.member_role === 'operator';
    const visibleStationIds = canReadAllTaskStations
      ? null
      : await this.stations.visibleStationIds(user.userId, user.roles, user.tenantId, user.dataScope);
    const links = allLinks.filter((link) =>
      visibleStationIds === null || visibleStationIds.includes(String(link.station_id)));
    const revisionsByStation = new Map<string, { bol_version: number; element_source: 'manual' | 'ai_assisted' | 'mixed'; element_count: number; ct: number }[]>();
    for (const link of links) {
      const rows = await this.ds.getRepository(Element).find({
        where: { tenant_id: user.tenantId, task_id: taskId, station_id: link.station_id } as any,
        order: { bol_version: 'ASC', seq: 'ASC' },
      });
      const byVersion = new Map<number, typeof rows>();
      for (const row of rows) {
        const version = Number(row.bol_version);
        byVersion.set(version, [...(byVersion.get(version) ?? []), row]);
      }
      const cycles = await this.ds.getRepository(CycleObservation).find({
        where: { tenant_id: user.tenantId, task_id: taskId, station_id: link.station_id } as any,
      });
      const templateActions = cycles.length ? await loadCycleTemplateActions(this.ds, cycles) : [];
      const segments = await this.ds.getRepository(DecompositionSegment).find({
        where: {
          tenant_id: user.tenantId,
          task_id: taskId,
          station_id: link.station_id,
          is_active: 1,
        },
      });
      revisionsByStation.set(link.station_id, [...byVersion.entries()].map(([bol_version, items]) => {
        const aiCount = items.filter((item) => item.source === 'ai_assisted').length;
        const element_source = aiCount === items.length
          ? 'ai_assisted'
          : aiCount === 0 ? 'manual' : 'mixed';
        const versionCycles = cycles.filter((cycle) => Number(cycle.bol_version) === bol_version);
        const operationMode = bol_version === Number(link.bol_version)
          ? link.operation_mode
          : 'person_only';
        const segmented = aggregateStationSegments(
          versionCycles,
          items,
          templateActions,
          segments.filter((segment) => Number(segment.bol_version) === bol_version),
          operationMode,
        );
        const cycleCt = segmented?.standard_ct_average ?? (versionCycles.length
          ? computeCycleMetrics(versionCycles, items, templateActions, operationMode).standard_ct_average
          : null);
        return {
          bol_version,
          element_source,
          element_count: items.length,
          ct: cycleCt ?? items.filter((item) => Number(item.outlier_flag) === 0)
            .reduce((sum, item) => sum + periodicUnitStandardTime(item, versionCycles), 0),
        };
      }));
    }
    return {
      ...this.taskDto(t, links.filter((l) => l.membership_status !== 'withdrawn').length, user, myMember?.member_role ?? null),
      stations: links.map((l) => ({
        station_id: l.station_id,
        station_code_snapshot: l.station_code_snapshot,
        station_name_snapshot: l.station_name_snapshot,
        bol_version: Number(l.bol_version),
        operation_mode: l.operation_mode,
        seq_no: Number(l.seq_no),
        membership_status: l.membership_status ?? 'active',
        withdrawn_at: l.withdrawn_at ?? null,
        withdrawn_by: l.withdrawn_by ?? null,
        withdrawal_reason: l.withdrawal_reason ?? null,
        analysis_revisions: revisionsByStation.get(l.station_id) ?? [],
      })),
    };
  }

  async listMembers(taskId: string, user: AuthUser) {
    await this.assertTaskReadable(taskId, user);
    const members = await this.ds.getRepository(TaskMember).find({
      where: { task_id: taskId, tenant_id: user.tenantId, status: 'active' },
      order: { created_at: 'ASC' },
    } as any);
    const ids = members.map((member) => member.user_id);
    const users = ids.length ? await this.ds.getRepository(User).find({
      where: { tenant_id: user.tenantId, user_id: In(ids), status: 'active' },
      select: ['user_id', 'username', 'display_name', 'email'],
    } as any) : [];
    const userById = new Map(users.map((row) => [row.user_id, row]));
    return {
      items: members.flatMap((member) => {
        const row = userById.get(member.user_id);
        return row ? [{
          user_id: row.user_id,
          username: row.username,
          display_name: row.display_name,
          member_role: member.member_role,
          added_at: member.created_at,
        }] : [];
      }),
    };
  }

  async memberCandidates(taskId: string, q: TaskMemberCandidatesDto, user: AuthUser) {
    await this.assertTaskManager(taskId, user);
    const qb = this.ds.getRepository(User).createQueryBuilder('user')
      .select(['user.user_id', 'user.username', 'user.display_name'])
      .where('user.tenant_id = :tenantId', { tenantId: user.tenantId })
      .andWhere('user.status = :status', { status: 'active' });
    if (q.q?.trim()) {
      qb.andWhere('(user.username LIKE :search OR user.display_name LIKE :search)', {
        search: `%${q.q.trim()}%`,
      });
    }
    return {
      items: await qb.orderBy('user.display_name', 'ASC').take(50).getMany(),
    };
  }

  async addMember(taskId: string, dto: AddTaskMemberDto, user: AuthUser) {
    const task = await this.assertTaskManager(taskId, user);
    this.assertEditableTask(task);
    if (dto.user_id === task.owner_user_id) {
      throw new BadRequestException('任务负责人无需重复添加为任务成员');
    }
    const target = await this.ds.getRepository(User).findOne({
      where: { user_id: dto.user_id, tenant_id: user.tenantId, status: 'active' },
    } as any);
    if (!target) throw new NotFoundException('同租户有效用户不存在');
    return this.ds.transaction(async (manager) => {
      const repo = manager.getRepository(TaskMember);
      const existing = await repo.findOne({
        where: { task_id: taskId, user_id: dto.user_id, tenant_id: user.tenantId },
      } as any);
      if (existing?.status === 'active') throw new ConflictException('该用户已是任务成员');
      const before = existing
        ? { member_role: existing.member_role, status: existing.status, removed_at: existing.removed_at }
        : null;
      if (existing) {
        await repo.update({ task_id: taskId, user_id: dto.user_id, tenant_id: user.tenantId } as any, {
          member_role: dto.member_role,
          status: 'active',
          added_by: user.userId,
          created_at: new Date(),
          removed_at: null,
          removed_by: null,
        });
      } else {
        await repo.save(repo.create({
          task_id: taskId,
          user_id: dto.user_id,
          tenant_id: user.tenantId,
          member_role: dto.member_role,
          status: 'active',
          added_by: user.userId,
          removed_at: null,
          removed_by: null,
        }));
      }
      await this.audit(manager, user, taskId, 'task_member_add', 'task_member', dto.user_id, before, {
        member_role: dto.member_role,
        status: 'active',
      });
      return { task_id: taskId, user_id: dto.user_id, member_role: dto.member_role, status: 'active' };
    });
  }

  async removeMember(taskId: string, userId: string, user: AuthUser) {
    const task = await this.assertTaskManager(taskId, user);
    if (userId === task.owner_user_id) throw new ConflictException('负责人不能作为成员移除；请先由管理员转交负责人');
    return this.ds.transaction(async (manager) => {
      const repo = manager.getRepository(TaskMember);
      const member = await repo.findOne({
        where: { task_id: taskId, user_id: userId, tenant_id: user.tenantId, status: 'active' },
      } as any);
      if (!member) throw new NotFoundException('活动任务成员不存在');
      const removedAt = new Date();
      await repo.update({ task_id: taskId, user_id: userId, tenant_id: user.tenantId } as any, {
        status: 'removed',
        removed_at: removedAt,
        removed_by: user.userId,
      });
      await this.audit(manager, user, taskId, 'task_member_remove', 'task_member', userId,
        { member_role: member.member_role, status: 'active' },
        { status: 'removed', removed_at: removedAt.toISOString() });
      return { task_id: taskId, user_id: userId, status: 'removed', removed_at: removedAt };
    });
  }

  async updateMemberRole(taskId: string, userId: string, dto: TaskMemberRoleDto, user: AuthUser) {
    const task = await this.assertTaskManager(taskId, user);
    this.assertEditableTask(task);
    const repo = this.ds.getRepository(TaskMember);
    const member = await repo.findOne({
      where: { task_id: taskId, user_id: userId, tenant_id: user.tenantId, status: 'active' },
    } as any);
    if (!member) throw new NotFoundException('活动任务成员不存在');
    if (member.member_role === dto.member_role) return { task_id: taskId, user_id: userId, member_role: dto.member_role };
    await this.ds.transaction(async (manager) => {
      await manager.getRepository(TaskMember).update(
        { task_id: taskId, user_id: userId, tenant_id: user.tenantId, status: 'active' } as any,
        { member_role: dto.member_role },
      );
      await this.audit(manager, user, taskId, 'task_member_role_change', 'task_member', userId,
        { member_role: member.member_role },
        { member_role: dto.member_role });
    });
    return { task_id: taskId, user_id: userId, member_role: dto.member_role };
  }

  async transferOwner(taskId: string, dto: TransferTaskOwnerDto, user: AuthUser) {
    if (!hasFullAccess(user.roles)) throw new ForbiddenException('只有管理员可以转交任务负责人');
    const task = await this.assertTaskReadable(taskId, user);
    if (task.round_type === 'legacy') throw new ConflictException('历史归集任务不能转交负责人');
    const target = await this.ds.getRepository(User).findOne({
      where: { user_id: dto.owner_user_id, tenant_id: user.tenantId, status: 'active' },
    } as any);
    if (!target) throw new NotFoundException('同租户有效用户不存在');
    if (task.owner_user_id === dto.owner_user_id) return this.detail(taskId, user);
    await this.ds.transaction(async (manager) => {
      await manager.getRepository(DecompositionTask).update(
        { task_id: taskId, tenant_id: user.tenantId },
        { owner_user_id: dto.owner_user_id },
      );
      await this.audit(manager, user, taskId, 'task_owner_transfer', 'decomposition_task', taskId,
        { owner_user_id: task.owner_user_id },
        { owner_user_id: dto.owner_user_id, target_username: target.username });
    });
    return this.detail(taskId, user);
  }

  async selectAnalysisVersion(
    taskId: string,
    stationId: string,
    dto: SelectAnalysisVersionDto,
    user: AuthUser,
  ) {
    const task = await this.assertTaskOperator(taskId, user);
    this.assertEditableTask(task);
    assertTaskBaselineSelectionEditable(String(task.status));
    const member = await this.links.findOne({
      task_id: taskId,
      station_id: stationId,
      tenant_id: user.tenantId,
    } as any);
    if (!member || member.membership_status === 'withdrawn') {
      throw new NotFoundException(`工位 ${stationId} 不属于任务 ${task.task_no} 的活动成员`);
    }
    const rows = await this.ds.getRepository(Element).find({
      where: {
        tenant_id: user.tenantId,
        task_id: taskId,
        station_id: stationId,
        bol_version: dto.bol_version,
      } as any,
    });
    if (rows.length === 0) throw new BadRequestException(`任务 ${task.task_no} 没有工位 ${stationId} 的 v${dto.bol_version} 要素修订`);
    const aiCount = rows.filter((row) => row.source === 'ai_assisted').length;
    const derivedSource = aiCount === rows.length ? 'ai_assisted' : aiCount === 0 ? 'manual' : 'mixed';
    if (derivedSource === 'mixed') throw new ConflictException('混合人工/AI 修订不能作为唯一分析依据');
    if (dto.element_source && dto.element_source !== derivedSource) {
      throw new ConflictException(`v${dto.bol_version} 的来源线是 ${derivedSource}，不能确认为 ${dto.element_source}`);
    }
    const operationMode = Number(member.bol_version) === dto.bol_version
      ? member.operation_mode
      : 'person_only';
    const ct = await this.calculateTaskStationCt(
      taskId, stationId, dto.bol_version, operationMode, user.tenantId,
    );
    await this.ds.transaction(async (manager) => {
      const before = {
        bol_version: member.bol_version,
        operation_mode: member.operation_mode,
        ct_snapshot: member.ct_snapshot,
      };
      await manager.createQueryBuilder()
        .update(TaskStation)
        .set({
          bol_version: dto.bol_version,
          operation_mode: operationMode,
          ct_snapshot: Math.round(ct * 100) / 100,
        })
        .where('task_id = :taskId AND station_id = :stationId AND tenant_id = :tenantId',
          { taskId, stationId, tenantId: user.tenantId })
        .execute();
      await this.audit(manager, user, taskId, 'analysis_version_select', 'task_station', stationId,
        before,
        {
          bol_version: dto.bol_version,
          operation_mode: operationMode,
          element_source: derivedSource,
          ct_snapshot: Math.round(ct * 100) / 100,
        });
    });
    return {
      task_id: taskId,
      station_id: stationId,
      bol_version: dto.bol_version,
      operation_mode: operationMode,
      element_source: derivedSource,
      ct: Math.round(ct * 100) / 100,
    };
  }

  async updateStationOperationMode(
    taskId: string,
    stationId: string,
    dto: UpdateTaskStationOperationModeDto,
    user: AuthUser,
  ) {
    const task = await this.assertTaskOperator(taskId, user);
    this.assertEditableTask(task);
    const member = await this.links.findOne({
      task_id: taskId,
      station_id: stationId,
      tenant_id: user.tenantId,
    } as any);
    if (!member || member.membership_status === 'withdrawn') {
      throw new NotFoundException(`工位 ${stationId} 不属于任务 ${task.task_no} 的活动成员`);
    }
    if (Number(member.bol_version) !== dto.bol_version) {
      throw new ConflictException(
        `工位当前锁定版本为 v${member.bol_version}；请刷新后再设置作业模式`,
      );
    }
    const existingElements = await this.ds.getRepository(Element).find({
      where: {
        tenant_id: user.tenantId,
        task_id: taskId,
        station_id: stationId,
        bol_version: dto.bol_version,
      } as any,
    });
    const modeIssues = validateElementsForOperationMode(existingElements, dto.operation_mode);
    if (modeIssues.length > 0) {
      const modeLabel = dto.operation_mode === 'person_only'
        ? '纯人工'
        : dto.operation_mode === 'machine_only' ? '纯设备' : '人机联合';
      throw new ConflictException(
        `无法切换为${modeLabel}：当前 v${dto.bol_version} 有 ${modeIssues.length} 条不兼容要素。${modeIssues[0].message}；请先修正要素，系统不会自动转换或删除已有记录`,
      );
    }
    const ct = await this.calculateTaskStationCt(
      taskId, stationId, dto.bol_version, dto.operation_mode, user.tenantId,
    );
    await this.ds.transaction(async (manager) => {
      const before = {
        bol_version: member.bol_version,
        operation_mode: member.operation_mode,
        ct_snapshot: member.ct_snapshot,
      };
      await manager.getRepository(TaskStation).update(
        { task_id: taskId, station_id: stationId, tenant_id: user.tenantId } as any,
        { operation_mode: dto.operation_mode, ct_snapshot: Math.round(ct * 100) / 100 },
      );
      await this.audit(manager, user, taskId, 'task_station_operation_mode_update', 'task_station', stationId,
        before,
        {
          bol_version: dto.bol_version,
          operation_mode: dto.operation_mode,
          ct_snapshot: Math.round(ct * 100) / 100,
        });
    });
    return {
      task_id: taskId,
      station_id: stationId,
      bol_version: dto.bol_version,
      operation_mode: dto.operation_mode,
      ct: Math.round(ct * 100) / 100,
    };
  }

  private async calculateTaskStationCt(
    taskId: string,
    stationId: string,
    bolVersion: number,
    operationMode: StationOperationMode,
    tenantId: string,
  ): Promise<number> {
    const where = { tenant_id: tenantId, task_id: taskId, station_id: stationId, bol_version: bolVersion };
    const [rows, cycles, segments] = await Promise.all([
      this.ds.getRepository(Element).find({ where: where as any }),
      this.ds.getRepository(CycleObservation).find({ where: where as any }),
      this.ds.getRepository(DecompositionSegment).find({
        where: { ...where, is_active: 1 } as any,
      }),
    ]);
    const templateActions = cycles.length ? await loadCycleTemplateActions(this.ds, cycles) : [];
    const segmented = aggregateStationSegments(cycles, rows, templateActions, segments, operationMode);
    const cycleCt = segmented?.standard_ct_average
      ?? (cycles.length ? computeCycleMetrics(cycles, rows, templateActions, operationMode).standard_ct_average : null);
    if (cycleCt !== null) return Math.round(cycleCt * 100) / 100;
    if (operationMode === 'machine_only') {
      return computeCycleMetrics([], rows, [], operationMode).standard_ct_average ?? 0;
    }
    return Math.round(rows
      .filter((row) => row.actor_kind !== 'machine' && Number(row.outlier_flag) === 0)
      .reduce((sum, row) => sum + periodicUnitStandardTime(row, cycles), 0) * 100) / 100;
  }

  /** 生成 DT-{YYYY}-{NNN}：已删除任务号也从审计记录保留，避免重新分配。 */
  private async nextTaskNo(tenantId: string): Promise<string> {
    const year = new Date().getFullYear();
    const prefix = `DT-${year}-`;
    const [rows, deletedRows] = await Promise.all([
      this.ds.getRepository(DecompositionTask)
      .createQueryBuilder('t')
      .select('t.task_no', 'task_no')
      .where('t.tenant_id = :tenant', { tenant: tenantId })
      .andWhere('t.task_no LIKE :prefix', { prefix: `${prefix}%` })
      .getRawMany<{ task_no: string }>(),
      this.ds.getRepository(AuditLog)
        .createQueryBuilder('a')
        .select('a.task_id', 'task_id')
        .where('a.tenant_id = :tenant', { tenant: tenantId })
        .andWhere('a.entity = :entity', { entity: 'decomposition_task' })
        .andWhere('a.action = :action', { action: 'task_delete' })
        .andWhere('a.task_id LIKE :prefix', { prefix: `${prefix}%` })
        .getRawMany<{ task_id: string }>(),
    ]);
    let max = 0;
    for (const taskNo of [...rows.map((row) => row.task_no), ...deletedRows.map((row) => row.task_id)]) {
      const n = Number.parseInt(String(taskNo).slice(prefix.length), 10);
      if (Number.isFinite(n) && n > max) max = n;
    }
    return `${prefix}${String(max + 1).padStart(3, '0')}`;
  }

  private ruleFingerprint(): string {
    const s = this.rules.snapshot();
    return ['va_rules', 'waste_triggers', 'ecrsa_map', 'motion_standard', 'motion_economy']
      .map((k) => `${k}:${s[k]?.version ?? '?'}`).join('|').slice(0, 128);
  }

  private async assertTaskLineAvailable(lineId: string, tenantId: string) {
    const localLine = await this.ds.getRepository(Line).findOne({
      where: { tenant_id: tenantId, line_id: lineId } as any,
    });
    // Keep existing local-only demo/history lines; new CMC-backed lines require a current enabled-state check.
    if (localLine && localLine.cmc_line_id == null) {
      const localStation = await this.ds.getRepository(Station).findOne({
        where: { tenant_id: tenantId, line_id: lineId } as any,
      });
      if (!localStation) throw new BadRequestException(`本地产线 ${lineId} 尚无工位`);
      return;
    }

    const activeLines = await this.ds.query(
      `SELECT TOP 1 pl.code
       FROM CMC.dbo.production_lines pl
       WHERE pl.code = @0 AND pl.is_enabled = 1`,
      [lineId],
    ) as { code: string }[];
    if (activeLines.length === 0) {
      throw new BadRequestException(`CMC 中不存在或已停用产线 ${lineId}，请刷新产线列表后重试`);
    }
  }

  private async assertTaskProjectAvailable(lineId: string, projectNumber: string) {
    const rows = await this.ds.query(
      `SELECT TOP 1 a.program_number
       FROM CMC.dbo.production_lines pl
       INNER JOIN CMC.dbo.project_line_allocations a ON a.line_id = pl.id
       WHERE pl.code = @0 AND pl.is_enabled = 1
         AND a.program_number = @1 AND a.is_enabled = 1`,
      [lineId, projectNumber],
    ) as { program_number: string }[];
    if (rows.length === 0) {
      throw new BadRequestException(`CMC 项目 ${projectNumber} 未分配到产线 ${lineId}`);
    }
  }

  async create(dto: CreateTaskDto, user: AuthUser) {
    if (dto.period_start && dto.period_end && dto.period_start > dto.period_end) {
      throw new BadRequestException('观测时间段起始日不能晚于结束日');
    }
    const projectNumber = String(dto.project_no_snapshot ?? '').trim();
    if (dto.no_project === true && projectNumber) {
      throw new BadRequestException('明确选择无项目时不能同时提交 CMC 项目号');
    }
    if (dto.no_project !== true && !projectNumber) {
      throw new BadRequestException('创建任务时必须选择 CMC 项目号，或明确选择无项目');
    }
    await this.assertTaskLineAvailable(dto.line_id, user.tenantId);
    if (dto.no_project !== true) {
      await this.assertTaskProjectAvailable(dto.line_id, projectNumber);
    }

    // Explicitly selected stations become readable only through this task's membership.
    const candidates = await this.ds.getRepository(Station).find({
      where: { tenant_id: user.tenantId, line_id: dto.line_id } as any,
      order: { station_code: 'ASC' },
    });
    const byId = new Map(candidates.map((station) => [String(station.station_id), station]));
    const wanted = dto.station_ids !== undefined
      ? [...new Set(dto.station_ids)]
      : candidates.map((station) => String(station.station_id));
    const missing = wanted.filter((id) => !byId.has(String(id)));
    if (missing.length) {
      throw new BadRequestException(`所选工位不存在于产线 ${dto.line_id} 或不属于当前租户`);
    }
    const chosen = wanted.map((id) => String(id));

    const taskNo = await this.nextTaskNo(user.tenantId);
    const taskId = taskNo; // 单主键，直接用人可读任务号作内部主键（租户内唯一由 DB 索引保证）
    let row: DecompositionTask;
    row = this.ds.getRepository(DecompositionTask).create({
        task_id: taskId,
        tenant_id: user.tenantId,
        task_no: taskNo,
        line_id: dto.line_id,
        name: dto.name,
        round_type: dto.round_type ?? 'baseline',
        round_no: 1,
        period_start: dto.period_start ?? null,
        period_end: dto.period_end ?? null,
        status: 'draft',
        baseline_task_id: dto.baseline_task_id ?? null,
        project_id: dto.project_id ?? null,
        project_no_snapshot: dto.no_project === true ? NO_CMC_PROJECT : projectNumber,
        rule_versions: this.ruleFingerprint(),
        owner_user_id: user.userId,
        created_by: user.username,
        closed_at: null,
      } as Partial<DecompositionTask>);
    try {
      await this.ds.transaction(async (manager) => {
        await manager.getRepository(DecompositionTask).save(row);
        const added = chosen.length ? await this.linkStations(row, chosen, user, manager) : [];
        await this.audit(manager, user, taskId, 'task_create', 'decomposition_task', taskId, null, {
          status: 'draft', line_id: row.line_id, station_ids: added.map((l) => l.station_id),
          project_binding: dto.no_project === true ? 'no_cmc_project' : projectNumber,
        });
      });
    } catch (e) {
      // 并发撞号（UQ_task_tenant_no）：不静默重试，明确让用户再提交一次
      throw new BadRequestException(`创建任务失败（任务号 ${taskNo}）：${(e as Error).message.slice(0, 120)}`);
    }
    return this.detail(row.task_id, user);
  }

  /** 批量纳入工位：任务负责人显式选择同租户同产线工位，锁定各自当前版本。 */
  async addStations(taskId: string, dto: AddStationsDto, user: AuthUser) {
    const t = await this.assertTaskManager(taskId, user);
    this.assertEditableTask(t);
    const candidates = await this.ds.getRepository(Station).find({ where: { station_id: In(dto.station_ids), tenant_id: user.tenantId } as any });
    const byId = new Map(candidates.map((station) => [String(station.station_id), station]));
    const chosen = [...new Set(dto.station_ids)].map(String);
    if (chosen.length === 0) throw new BadRequestException('至少选择一个工位');
    const missing = chosen.filter((id) => !byId.has(id));
    if (missing.length) throw new BadRequestException('所选工位不存在或不属于当前租户');
    if (chosen.some((id) => String(byId.get(id)!.line_id) !== String(t.line_id))) {
      throw new BadRequestException(`所选工位必须属于任务产线 ${t.line_id}`);
    }
    return this.ds.transaction(async (manager) => {
      const current = await manager.getRepository(DecompositionTask).findOne({
        where: { tenant_id: user.tenantId, task_id: taskId } as any,
      });
      if (!current) throw new NotFoundException(`任务 ${taskId} 不存在`);
      this.assertEditableTask(current);
      const added = await this.linkStations(current, chosen, user, manager);
      if (added.length) {
        await this.audit(manager, user, t.task_id, 'task_station_add', 'task_station', t.task_id, null, {
          station_ids: added.map((l) => l.station_id),
        });
      }
      return { added: added.length, total: (await manager.getRepository(TaskStation).count({
        where: { task_id: t.task_id, tenant_id: user.tenantId, membership_status: 'active' } as any,
      })) };
    });
  }

  private async linkStations(t: DecompositionTask, stationIds: string[], user: AuthUser, manager: EntityManager) {
    const stations = await manager.getRepository(Station).find({ where: { station_id: In(stationIds), tenant_id: user.tenantId } as any });
    const existing = await manager.getRepository(TaskStation).find({ where: { task_id: t.task_id, tenant_id: user.tenantId } as any });
    const have = new Set(existing.map((l) => l.station_id));
    const withdrawn = new Set(existing.filter((l) => l.membership_status === 'withdrawn').map((l) => l.station_id));
    if (stationIds.some((id) => withdrawn.has(id))) {
      throw new ConflictException('已退出的工位不能重新加入同一任务');
    }
    let maxSeq = existing.reduce((a, l) => Math.max(a, Number(l.seq_no)), 0);
    const fresh = stations.filter((s) => !have.has(s.station_id))
      .sort((a, b) => String(a.station_id).localeCompare(String(b.station_id)));
    if (fresh.length) {
      const rows = fresh.map((s) => manager.getRepository(TaskStation).create({
        task_id: t.task_id,
        station_id: s.station_id,
        tenant_id: user.tenantId,
        station_code_snapshot: s.station_code,
        station_name_snapshot: s.name,
        bol_version: Number(s.version) || 1,
        ct_snapshot: s.ct ?? null,
        tt_snapshot: s.tt ?? null,
        seq_no: ++maxSeq,
        membership_status: 'active',
      }));
      await manager.getRepository(TaskStation).save(rows);
      return rows;
    }
    return [];
  }

  async start(taskId: string, user: AuthUser) {
    return this.transition(taskId, user, 'start');
  }

  async complete(taskId: string, user: AuthUser) {
    await this.ds.transaction(async (manager) => {
      const task = await this.assertTaskManager(taskId, user);
      const transition = taskTransition(task.status, 'complete');
      if (!transition || task.round_type === 'legacy') {
        throw new ConflictException('只有进行中的任务可以完成');
      }

      const cases = await manager.getRepository(ImprovementCase).find({
        where: { tenant_id: user.tenantId, task_id: taskId } as any,
      });
      const acceptedIds = cases.filter((c) => c.status === 'accepted').map((c) => c.case_id);
      const improvements = acceptedIds.length
        ? await manager.getRepository(Improvement).find({
          where: { tenant_id: user.tenantId, task_id: taskId, case_id: In(acceptedIds) } as any,
        })
        : [];
      const improvementByCase = new Map(improvements.map((item) => [item.case_id, item.status]));
      const issues = taskCompletionBlockers(cases.map((c) => ({
        case_id: c.case_id,
        status: c.status,
        reject_reason: c.reject_reason,
        decision_reason: c.decision_reason,
        verified_at: c.verified_at,
        improvement_status: c.imp_id ? improvementByCase.get(c.case_id) ?? null : null,
      })));
      if (issues.length) {
        throw new ConflictException({
          message: `任务不能完成：${issues.length} 个改善项未满足完成条件`,
          issues: issues.slice(0, 50),
        });
      }

      const completedAt = new Date();
      const result = await manager.getRepository(DecompositionTask).update(
        { task_id: taskId, tenant_id: user.tenantId, status: transition.from },
        { status: transition.to, closed_at: completedAt },
      );
      if (result.affected === 0) throw new ConflictException('任务状态已变化，请刷新后重试');
      await this.audit(manager, user, taskId, 'task_complete', 'decomposition_task', taskId,
        { status: task.status }, { status: transition.to, closed_at: completedAt.toISOString() });
    });
    return this.detail(taskId, user);
  }

  async archive(taskId: string, user: AuthUser) {
    return this.transition(taskId, user, 'archive');
  }

  async deleteTask(taskId: string, user: AuthUser) {
    return this.ds.transaction('SERIALIZABLE', async (manager) => {
      const task = await manager.getRepository(DecompositionTask).findOne({
        where: { task_id: taskId, tenant_id: user.tenantId } as any,
      });
      if (!task) throw new NotFoundException(`任务 ${taskId} 不存在`);
      if (task.created_by !== user.username && !hasFullAccess(user.roles)) {
        throw new ForbiddenException('只有任务建立用户或管理员可以删除任务');
      }
      if (task.round_type === 'legacy') {
        throw new ConflictException('历史归集任务不能删除');
      }

      const dependentTasks = await manager.getRepository(DecompositionTask).count({
        where: { tenant_id: user.tenantId, baseline_task_id: taskId } as any,
      });
      if (dependentTasks > 0) {
        throw new ConflictException('该任务已被其他任务用作基线，不能删除');
      }
      if (await this.hasTaskBusinessData(manager, taskId, user.tenantId)) {
        throw new ConflictException('该任务已有分解、AI、改善或导出数据，不能删除；请归档以保留履历');
      }

      await this.audit(manager, user, taskId, 'task_delete', 'decomposition_task', taskId, {
        task_no: task.task_no,
        name: task.name,
        status: task.status,
        created_by: task.created_by,
      }, null);
      await manager.getRepository(TaskMember).delete({ task_id: taskId, tenant_id: user.tenantId } as any);
      await manager.getRepository(TaskStation).delete({ task_id: taskId, tenant_id: user.tenantId } as any);
      await manager.getRepository(DecompositionTask).delete({ task_id: taskId, tenant_id: user.tenantId } as any);
      return { task_id: taskId, deleted: true };
    });
  }

  private async transition(taskId: string, user: AuthUser, operation: TaskLifecycleAction) {
    await this.ds.transaction(async (manager) => {
      const task = await this.assertTaskManager(taskId, user);
      const transition = taskTransition(task.status, operation);
      if (!transition || task.round_type === 'legacy') {
        throw new ConflictException(`非法任务状态转换：${task.status} → ${operation}`);
      }
      if (transition.to === 'active') {
        const memberCount = await manager.getRepository(TaskStation).count({
          where: { task_id: taskId, tenant_id: user.tenantId, membership_status: 'active' } as any,
        });
        if (memberCount === 0) throw new ConflictException('任务至少需要一个活动工位才能开始');
      }
      const patch: Partial<DecompositionTask> = { status: transition.to };
      const result = await manager.getRepository(DecompositionTask).update(
        { task_id: taskId, tenant_id: user.tenantId, status: transition.from },
        patch,
      );
      if (result.affected === 0) throw new ConflictException('任务状态已变化，请刷新后重试');
      await this.audit(manager, user, taskId, `task_${operation}`, 'decomposition_task', taskId,
        { status: transition.from }, { status: transition.to, operator: user.userId });
    });
    return this.detail(taskId, user);
  }

  private async hasTaskData(manager: EntityManager, taskId: string, stationId: string, tenantId: string) {
    const where = { tenant_id: tenantId, task_id: taskId, station_id: stationId };
    const counts = await Promise.all([
      manager.getRepository(Element).count({ where: where as any }),
      manager.getRepository(AiWasteBatch).count({ where: where as any }),
      manager.getRepository(AiSuggestionBatch).count({ where: where as any }),
      manager.getRepository(ImprovementCase).count({ where: where as any }),
      manager.getRepository(Improvement).count({ where: where as any }),
      manager.getRepository(AiWasteFinding).count({ where: { tenant_id: tenantId, station_id: stationId, origin: 'manual' } as any }),
      manager.getRepository(AiWasteIssue).count({ where: { tenant_id: tenantId, station_id: stationId, origin: 'manual' } as any }),
      manager.getRepository(AiWasteBatch).count({
        where: { tenant_id: tenantId, station_id: stationId, task_id: IsNull() } as any,
      }),
      manager.getRepository(AiSuggestionBatch).count({
        where: { tenant_id: tenantId, station_id: stationId, task_id: IsNull() } as any,
      }),
      manager.getRepository(ImprovementCase).count({
        where: { tenant_id: tenantId, station_id: stationId, task_id: IsNull() } as any,
      }),
      manager.getRepository(Improvement).count({
        where: { tenant_id: tenantId, station_id: stationId, task_id: IsNull() } as any,
      }),
    ]);
    return counts.some((count) => count > 0);
  }

  private async hasTaskBusinessData(manager: EntityManager, taskId: string, tenantId: string) {
    const where = { tenant_id: tenantId, task_id: taskId };
    const counts = await Promise.all([
      manager.getRepository(Element).count({ where: where as any }),
      manager.getRepository(CycleObservation).count({ where: where as any }),
      manager.getRepository(AiTask).count({ where: { tenant_id: tenantId, decomp_task_id: taskId } as any }),
      manager.getRepository(AiSuggestionBatch).count({ where: where as any }),
      manager.getRepository(AiWasteBatch).count({ where: where as any }),
      manager.getRepository(AiWasteAnalysisSet).count({ where: where as any }),
      manager.getRepository(ImprovementCase).count({ where: where as any }),
      manager.getRepository(Improvement).count({ where: where as any }),
      manager.getRepository(BatchExportRecord).count({ where: where as any }),
    ]);
    return counts.some((count) => count > 0);
  }

  async removeStation(taskId: string, stationId: string, user: AuthUser) {
    const task = await this.assertTaskManager(taskId, user);
    this.assertEditableTask(task);
    return this.ds.transaction(async (manager) => {
      const currentTask = await manager.getRepository(DecompositionTask).findOne({
        where: { task_id: taskId, tenant_id: user.tenantId } as any,
      });
      if (!currentTask) throw new NotFoundException(`任务 ${taskId} 不存在`);
      this.assertEditableTask(currentTask);
      const member = await manager.getRepository(TaskStation).findOne({
        where: { task_id: taskId, station_id: stationId, tenant_id: user.tenantId } as any,
      });
      if (!member || member.membership_status === 'withdrawn') throw new NotFoundException('任务中的活动工位成员不存在');
      if (await this.hasTaskData(manager, taskId, stationId, user.tenantId)) {
        throw new ConflictException('该工位已有分解或改善数据，不能移除；请执行退出并保留履历');
      }
      await manager.getRepository(TaskStation).delete({ task_id: taskId, station_id: stationId, tenant_id: user.tenantId } as any);
      await this.audit(manager, user, taskId, 'task_station_remove', 'task_station', stationId,
        { membership_status: 'active', bol_version: member.bol_version }, null);
      return { task_id: taskId, station_id: stationId, removed: true };
    });
  }

  async withdrawStation(taskId: string, stationId: string, dto: WithdrawStationDto, user: AuthUser) {
    const task = await this.assertTaskManager(taskId, user);
    this.assertEditableTask(task);
    const reason = dto.reason.trim();
    if (reason.length < 4) throw new BadRequestException('退出原因至少 4 个字符');
    return this.ds.transaction(async (manager) => {
      const currentTask = await manager.getRepository(DecompositionTask).findOne({
        where: { task_id: taskId, tenant_id: user.tenantId } as any,
      });
      if (!currentTask) throw new NotFoundException(`任务 ${taskId} 不存在`);
      this.assertEditableTask(currentTask);
      const repo = manager.getRepository(TaskStation);
      const member = await repo.findOne({
        where: { task_id: taskId, station_id: stationId, tenant_id: user.tenantId } as any,
      });
      if (!member || member.membership_status === 'withdrawn') throw new NotFoundException('任务中的活动工位成员不存在');
      if (!(await this.hasTaskData(manager, taskId, stationId, user.tenantId))) {
        throw new ConflictException('该工位尚无分解或改善数据，请直接移除而不是退出');
      }
      const withdrawnAt = new Date();
      await repo.update({ task_id: taskId, station_id: stationId, tenant_id: user.tenantId } as any, {
        membership_status: 'withdrawn',
        withdrawn_at: withdrawnAt,
        withdrawn_by: user.userId,
        withdrawal_reason: reason.slice(0, 256),
      });
      await this.audit(manager, user, taskId, 'task_station_withdraw', 'task_station', stationId,
        { membership_status: 'active' },
        { membership_status: 'withdrawn', withdrawn_at: withdrawnAt.toISOString(), reason: reason.slice(0, 256) });
      return { task_id: taskId, station_id: stationId, membership_status: 'withdrawn', withdrawn_at: withdrawnAt };
    });
  }

  /**
   * 从基线任务复制要素快照作为新任务起点（任务隔离的可执行闭环）。
   * 不改源任务任何行；新行 element_id = {taskNo}-{stationId}-V{version}-{seq}（跨任务不撞号）。
   * 幂等：目标任务已存在同 (station, version, seq) 则跳过；归档任务不可作为复制目标。
   */
  async cloneElements(taskId: string, dto: CloneElementsDto, user: AuthUser) {
    const target = await this.assertTaskManager(taskId, user);
    const source = await this.assertTaskReadable(dto.from_task_id, user);
    if (target.task_id === source.task_id) throw new BadRequestException('源任务与目标任务不能相同');
    if (target.line_id !== source.line_id) throw new BadRequestException('跨产线任务不能复制要素');
    this.assertEditableTask(target);
    // 源工位必须可读（逐工位 assertReadable，沿用既有 ACL）
    const srcLinks = await this.links.find({
      task_id: source.task_id, tenant_id: user.tenantId, membership_status: 'active',
    } as any);

    return this.ds.transaction(async (manager) => {
      const currentTarget = await manager.getRepository(DecompositionTask).findOne({
        where: { tenant_id: user.tenantId, task_id: target.task_id } as any,
      });
      if (!currentTarget) throw new NotFoundException(`任务 ${target.task_id} 不存在`);
      this.assertEditableTask(currentTarget);

      const linksRepo = manager.getRepository(TaskStation);
      const targetLinks = await linksRepo.find({ where: { task_id: target.task_id, tenant_id: user.tenantId } as any });
      const targetByStation = new Map(targetLinks.map((link) => [link.station_id, link]));
      const sourceByStation = new Map(srcLinks.map((link) => [link.station_id, link]));
      if (srcLinks.some((link) => targetByStation.get(link.station_id)?.membership_status === 'withdrawn')) {
        throw new ConflictException('已退出的工位不能重新加入同一任务');
      }
      const missing = [...sourceByStation.entries()].filter(([stationId]) => !targetByStation.has(stationId));

      if (missing.length) {
        let nextSeq = targetLinks.reduce((max, link) => Math.max(max, Number(link.seq_no) || 0), 0);
        const addedLinks = missing.map(([stationId, link]) => linksRepo.create({
          task_id: target.task_id, station_id: stationId, tenant_id: user.tenantId,
          station_code_snapshot: link.station_code_snapshot, station_name_snapshot: link.station_name_snapshot,
          bol_version: Number(link.bol_version), ct_snapshot: link.ct_snapshot, tt_snapshot: link.tt_snapshot,
          seq_no: ++nextSeq, membership_status: 'active',
        }));
        await linksRepo.save(addedLinks);
        await this.audit(manager, user, target.task_id, 'task_station_add', 'task_station', target.task_id,
          null, { station_ids: addedLinks.map((link) => link.station_id), source_task_id: source.task_id });
      }

      const elementsRepo = manager.getRepository(Element);
      const sourceElements = await elementsRepo.find({
        where: { tenant_id: user.tenantId, task_id: source.task_id } as any,
      });
      const sourceValid = sourceElements.filter((element) => {
        const link = sourceByStation.get(element.station_id);
        return link && Number(element.bol_version) === Number(link.bol_version);
      });
      const existing = await elementsRepo.find({
        where: { tenant_id: user.tenantId, task_id: target.task_id } as any,
      });
      const taken = new Set(existing.map((element) => `${element.station_id}|${element.bol_version}|${element.seq}`));
      const fresh = sourceValid.filter((element) => !taken.has(
        `${element.station_id}|${element.bol_version}|${element.seq}`,
      ));
      const sourceCycleIds = new Set(fresh.map((element) => element.cycle_id).filter((id): id is string => !!id));
      const sourceCycles = sourceCycleIds.size
        ? await manager.getRepository(CycleObservation).find({
          where: { tenant_id: user.tenantId, task_id: source.task_id } as any,
        })
        : [];
      const sourceCyclesToCopy = sourceCycles.filter((cycle) => {
        const sourceLink = sourceByStation.get(cycle.station_id);
        return sourceCycleIds.has(cycle.cycle_id)
          && sourceLink
          && Number(cycle.bol_version) === Number(sourceLink.bol_version);
      });
      const targetCycles = sourceCyclesToCopy.length
        ? await manager.getRepository(CycleObservation).find({
          where: { tenant_id: user.tenantId, task_id: target.task_id } as any,
        })
        : [];
      const targetCycleBySignature = new Map(targetCycles.map((cycle) => [
        [
          cycle.station_id, cycle.bol_version, cycle.cycle_no, cycle.start_ms, cycle.end_ms,
          cycle.status, cycle.include_in_stats, cycle.reason ?? '',
        ].join('|'),
        cycle.cycle_id,
      ]));
      const cycleIdBySourceId = new Map<string, string>();
      const copiedCycles: CycleObservation[] = [];
      for (const cycle of sourceCyclesToCopy) {
        const signature = [
          cycle.station_id, cycle.bol_version, cycle.cycle_no, cycle.start_ms, cycle.end_ms,
          cycle.status, cycle.include_in_stats, cycle.reason ?? '',
        ].join('|');
        const existingCycleId = targetCycleBySignature.get(signature);
        if (existingCycleId) {
          cycleIdBySourceId.set(cycle.cycle_id, existingCycleId);
          continue;
        }
        const cycleId = randomUUID();
        cycleIdBySourceId.set(cycle.cycle_id, cycleId);
        copiedCycles.push(manager.getRepository(CycleObservation).create({
          cycle_id: cycleId,
          tenant_id: cycle.tenant_id,
          task_id: target.task_id,
          station_id: cycle.station_id,
          bol_version: cycle.bol_version,
          cycle_no: cycle.cycle_no,
          start_ms: cycle.start_ms,
          end_ms: cycle.end_ms,
          status: cycle.status,
          include_in_stats: cycle.include_in_stats,
          reason: cycle.reason,
          cycle_template_id: cycle.cycle_template_id,
          created_by: user.userId,
        }));
      }
      if (copiedCycles.length) {
        await manager.getRepository(CycleObservation).save(copiedCycles);
      }
      if (fresh.length) {
        const rows = fresh.map((element) => {
          const newId = taskElementId(target.task_no, element.station_id, Number(element.bol_version), Number(element.seq));
          if (newId.length > 96) throw new BadRequestException(`跨任务要素编码超长（96）：${newId}`);
          return elementsRepo.create({
            element_id: newId,
            tenant_id: user.tenantId,
            task_id: target.task_id,
            station_id: element.station_id,
            seq: element.seq,
            start_ms: element.start_ms,
            dur_s: element.dur_s,
            hand: element.hand,
            type: element.type,
            desc: element.desc,
            va_class: element.va_class,
            outlier_flag: element.outlier_flag,
            outlier_reason: element.outlier_reason,
            video_id: element.video_id,
            source: element.source,
            rating: element.rating,
            allowance: element.allowance,
            std_time: element.std_time,
            bol_version: element.bol_version,
            cycle_id: element.cycle_id ? cycleIdBySourceId.get(element.cycle_id) ?? null : null,
            template_element_id: element.template_element_id,
          } as Partial<Element>);
        });
        await elementsRepo.save(rows, { chunk: 100 });
      }
      if (fresh.length || missing.length) {
        await this.audit(manager, user, target.task_id, 'task_clone_elements', 'decomposition_task', target.task_id,
          null, { source_task_id: source.task_id, copied: fresh.length, skipped: sourceValid.length - fresh.length });
      }
      this.log.log(`任务 ${target.task_no} 从 ${source.task_no} 复制要素 ${fresh.length} 条（跳过 ${sourceValid.length - fresh.length}）`);
      return { copied: fresh.length, skipped: sourceValid.length - fresh.length, task_id: target.task_id };
    });
  }
}
