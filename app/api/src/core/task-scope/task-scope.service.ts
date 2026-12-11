import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';
import { AuthUser } from '../../auth/auth-user.interface';
import { DecompositionTask } from '../../entities/decomposition-task.entity';
import { TaskStation } from '../../entities/task-station.entity';
import { Station } from '../../entities/station.entity';
import { assertTaskOperable, BLOCKED_SCOPE, canReadTaskStationData, NO_SCOPE, TaskScope, TaskScopeSource, findReadableTask, readableTasks, scopeOf } from './task-scope';
import { currentTaskScope, currentTaskUser, markTaskScope } from './task-scope-context';
import { currentTenantId } from '../../tenant/tenant-context';
import { hasFullAccess } from '../../rbac/full-access';

const isActive = (t: DecompositionTask) => String(t.status) === 'active' && t.round_type !== 'legacy';
const isLegacy = (t: DecompositionTask) => t.round_type === 'legacy';

/**
 * 聚合读默认任务：同一工位/产线允许归属多个生效任务（任务+工位才是数据主键），
 * 未显式指定 task_id 时按创建时间取最新一个，避免把整张看板打成 409。
 * 单工位读写仍要求显式指定，不在此处放宽。
 */
const latestTask = (tasks: DecompositionTask[]): DecompositionTask =>
  [...tasks].sort((a, b) => {
    const diff = new Date(b.created_at as any).getTime() - new Date(a.created_at as any).getTime();
    return diff !== 0 ? diff : String(b.task_id).localeCompare(String(a.task_id));
  })[0];

/**
 * Phase 3 / Wave 1 · 任务上下文解析服务（D1）。
 *
 * 之所以做成只依赖 DataSource 的 @Global 服务：StationsService 也要用它给新建工位
 * 自动关联任务，若反过来注入 TasksService/StationsService 会形成模块循环依赖。
 * 任务可读性校验仍走 findReadableTask —— 与 TasksService.assertTaskReadable 同一实现。
 *
 * 聚合路径遇到业务异常原样抛出；环境/数据库异常会返回 BLOCKED_SCOPE，避免未解析的任务范围
 * 变成不带 task_id 条件的开放查询。没有任何任务记录时才走显式 NO_SCOPE 兼容路径。
 */
@Injectable()
export class TaskScopeService {
  private readonly log = new Logger(TaskScopeService.name);

  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  /**
   * 便捷入口：从请求级租户 ALS 取 tenantId，供没有 AuthUser 参数的 Service 使用。
   * 自动继承/回落与显式校验都只依赖 tenantId，故语义与 resolve() 完全一致。
   */
  async resolveCurrent(stationId: string, explicit?: string | null): Promise<TaskScope> {
    const user = currentTaskUser();
    if (!user) throw new ForbiddenException('无法校验当前用户的任务访问权限');
    return this.resolve(user, stationId, explicit);
  }

  async selectedStationVersion(stationId: string, taskId: string | null, stationVersion?: number): Promise<number> {
    const fallbackVersion = Number(stationVersion);
    if (!taskId) {
      if (!Number.isSafeInteger(fallbackVersion) || fallbackVersion < 1) {
        throw new ConflictException(`工位 ${stationId} 的当前版本无效`);
      }
      return fallbackVersion;
    }

    const member = await this.ds.getRepository(TaskStation).findOne({
      where: {
        tenant_id: currentTenantId() ?? 'DEFAULT',
        task_id: taskId,
        station_id: stationId,
        membership_status: 'active',
      },
    } as any);
    if (!member) throw new NotFoundException(`工位 ${stationId} 不属于任务 ${taskId}`);

    const selectedVersion = Number(member.bol_version);
    if (!Number.isSafeInteger(selectedVersion) || selectedVersion < 1) {
      throw new ConflictException(`任务 ${taskId} 中工位 ${stationId} 的分析依据版本无效`);
    }
    return selectedVersion;
  }

  async resolveForLineCurrent(lineId: string, explicit?: string | null): Promise<TaskScope> {
    const user = currentTaskUser();
    if (!user) throw new ForbiddenException('无法校验当前用户的任务访问权限');
    return this.resolveForLine(user, lineId, explicit);
  }

  /**
   * Task-scoped mutation guard. Reads may access closed-task snapshots; writes require
   * an active task and an active task-station membership. Unscoped legacy writes remain
   * available only for stations that have never been assigned to a task.
   */
  async assertWritable(stationId: string, explicit?: string | null, actor?: AuthUser): Promise<TaskScope> {
    const user = actor ?? currentTaskUser();
    if (!user) throw new ForbiddenException('无法校验当前用户的任务写入权限');
    const tenantId = user.tenantId ?? currentTenantId() ?? 'DEFAULT';
    const requestScope = currentTaskScope();
    const taskId = explicit || (requestScope?.source === 'explicit' ? requestScope.task_id : null);
    if (!taskId) {
      throw new ConflictException('写入必须指定改善任务 task_id；历史兼容视图为只读');
    }
    const scope = await this.resolve(user, stationId, taskId);
    if (scope.task_id) {
      const task = await assertTaskOperable(this.ds, scope.task_id, user);
      if (String(task.tenant_id) !== String(tenantId) || task.status !== 'active' || task.round_type === 'legacy') {
        throw new ConflictException(`任务「${scope.task_no ?? scope.task_id}」不是进行中状态，不能写入`);
      }
      const member = await this.ds.getRepository(TaskStation).findOne({
        where: { tenant_id: tenantId, task_id: task.task_id, station_id: stationId, membership_status: 'active' },
      } as any);
      if (!member || member.membership_status === 'withdrawn') {
        throw new ConflictException(`工位 ${stationId} 不是任务 ${task.task_no} 的活动成员，不能写入`);
      }
      return scope;
    }
    throw new ConflictException(`工位 ${stationId} 不属于有效改善任务，不能写入`);
  }

  async assertCanAddStation(user: AuthUser, taskId: string, lineId?: string): Promise<DecompositionTask> {
    const task = await findReadableTask(this.ds, taskId, user);
    if (task.owner_user_id !== user.userId && !hasFullAccess(user.roles)) {
      throw new ForbiddenException('只有任务负责人或管理员可以向任务添加工位');
    }
    if (lineId && String(task.line_id) !== String(lineId)) {
      throw new BadRequestException(`任务 ${task.task_no} 不属于产线 ${lineId}`);
    }
    if (task.round_type === 'legacy' || !['draft', 'active'].includes(String(task.status))) {
      throw new ConflictException(`任务 ${task.task_no} 不能纳入新工位`);
    }
    return task;
  }

  /** 单工位上下文（读/写要素的主入口） */
  async resolve(user: AuthUser, stationId: string, explicit?: string | null): Promise<TaskScope> {
    const scope = await this.resolveStation(user, stationId, explicit);
    markTaskScope(scope);
    return scope;
  }

  async canReadStationData(user: AuthUser, taskId: string): Promise<boolean> {
    return canReadTaskStationData(this.ds, taskId, user);
  }

  /** 产线级上下文（产线分析 / 对比；产线归属多个生效任务时要求显式指定） */
  async resolveForLine(user: AuthUser, lineId: string, explicit?: string | null): Promise<TaskScope> {
    let scope: TaskScope;
    if (explicit) {
      const t = await findReadableTask(this.ds, explicit, user);
      if (String(t.line_id) !== String(lineId)) {
        throw new BadRequestException(`任务 ${t.task_no} 不属于产线 ${lineId}`);
      }
      scope = scopeOf(t, 'explicit');
    } else {
      const tasks = await this.tasksOfLine(user.tenantId, lineId);
      const readable = await readableTasks(this.ds, tasks, user);
      const candidates = readable.filter((task) => !isLegacy(task));
      if (candidates.length) {
        // 多生效任务并存是合法数据形态：聚合读默认取最新任务，显式 task_id 仍优先
        scope = scopeOf(latestTask(candidates), 'inherited');
      } else if (tasks.some((task) => !isLegacy(task))) {
        throw new ConflictException('该产线存在改善任务，但当前用户无权访问；请联系任务负责人');
      } else {
        const legacy = readable.find(isLegacy);
        scope = legacy ? scopeOf(legacy, 'legacy-fallback') : NO_SCOPE;
      }
    }
    markTaskScope(scope);
    return scope;
  }

  async readableTask(user: AuthUser, taskId: string): Promise<DecompositionTask> {
    return findReadableTask(this.ds, taskId, user);
  }

  /**
   * 跨工位 / 跨产线聚合（dashboard / lines）：返回 station_id → scope。
   *
   * 任务属于单产线，但驾驶舱与产线概览天然跨产线：显式指定任务时，
   * 只有该任务产线的工位采用它；其余工位按各自默认上下文（自动继承或
   * 本产线 legacy）解析，绝不因「工位不属于该任务」把整张看板打成 400。
   * 这样既保证 A 任务要素不串进 B 任务，也不破坏既有跨产线聚合口径。
   */
  async resolveStationMap(
    stations: { station_id: string; tenant_id: string; line_id: string }[],
    explicit?: string | null,
  ): Promise<Map<string, TaskScope>> {
    const requestUser = currentTaskUser();
    if (!requestUser) throw new ForbiddenException('无法校验当前用户的任务访问权限');
    let explicitTask: DecompositionTask | null = null;
    if (explicit) {
      explicitTask = await findReadableTask(this.ds, explicit, requestUser);
    }
    const out = new Map<string, TaskScope>();
    for (const s of stations) {
      const user = { ...requestUser, tenantId: s.tenant_id ?? currentTenantId() ?? 'DEFAULT' };
      const scope = explicitTask && String(s.line_id) === String(explicitTask.line_id)
        ? scopeOf(explicitTask, 'explicit')
        : await this.resolveAggregateStation(user, String(s.station_id));
      out.set(String(s.station_id), scope);
    }
    if (out.size) markTaskScope([...out.values()][0]);
    return out;
  }

  /**
   * A-103-6：新建工位自动关联当前任务写 t_task_station（锁 bol_version）。
   * 前端无需新增必填步骤；多生效任务或无任务按 D2 回落 legacy / none 并标注。
   * 失败只告警不阻断建工位（隔离 SQLite 无任务表时必须能建工位）。
   */
  async linkNewStation(
    user: AuthUser,
    station: { station_id: string; station_code: string; line_id: string; name: string; version: number; ct?: number | null; tt?: number | null },
    explicit?: string | null,
  ): Promise<{ task_id: string | null; linked: boolean; source: TaskScopeSource }> {
    if (!explicit) return { task_id: null, linked: false, source: 'none' };
    const t = await this.assertCanAddStation(user, explicit, station.line_id);
    const scope = scopeOf(t, 'explicit');
    const repo = this.ds.getRepository(TaskStation);
    const exists = await repo.findOne({
      where: { tenant_id: user.tenantId, task_id: scope.task_id, station_id: station.station_id },
    } as any);
    if (exists?.membership_status === 'withdrawn') {
      throw new ConflictException(`工位 ${station.station_id} 已退出任务 ${scope.task_no ?? scope.task_id}`);
    }
    if (!exists) {
      const links = await repo.find({ where: { tenant_id: user.tenantId, task_id: scope.task_id } } as any);
      const maxSeq = links.reduce((a, l) => Math.max(a, Number(l.seq_no) || 0), 0);
      await repo.save(repo.create({
        task_id: scope.task_id,
        station_id: station.station_id,
        tenant_id: user.tenantId,
        station_code_snapshot: station.station_code,
        station_name_snapshot: station.name,
        bol_version: Number(station.version) || 1,
        ct_snapshot: station.ct ?? null,
        tt_snapshot: station.tt ?? null,
        seq_no: maxSeq + 1,
      } as any));
    }
    markTaskScope(scope);
    return { task_id: scope.task_id, linked: true, source: scope.source };
  }

  private async resolveStation(user: AuthUser, stationId: string, explicit?: string | null): Promise<TaskScope> {
    if (explicit) {
      const t = await findReadableTask(this.ds, explicit, user);
      const station = await this.ds.getRepository(Station).findOne({
        where: { station_id: stationId, tenant_id: user.tenantId },
      } as any);
      if (!station) throw new NotFoundException(`工位 ${stationId} 不存在`);
      if (String(station.line_id) !== String(t.line_id)) {
        throw new BadRequestException(`任务 ${t.task_no} 不属于产线 ${station.line_id}`);
      }
      const membership = await this.ds.getRepository(TaskStation).findOne({
        where: {
          tenant_id: user.tenantId,
          task_id: t.task_id,
          station_id: stationId,
          membership_status: 'active',
        } as any,
      });
      if (!membership) throw new NotFoundException(`工位 ${stationId} 不属于任务 ${t.task_no}`);
      return scopeOf(t, 'explicit');
    }
    const station = await this.ds.getRepository(Station).findOne({
      where: { station_id: stationId, tenant_id: user.tenantId },
    } as any);
    if (!station) return NO_SCOPE;
    const all = await this.tasksOfLine(user.tenantId, station.line_id);
    const readable = await readableTasks(this.ds, all, user);
    const candidates = readable.filter((task) => !isLegacy(task));
    if (candidates.length) {
      throw new ConflictException({
        message: `工位 ${stationId} 有改善任务，请显式指定 task_id；历史兼容视图为只读`,
        candidates: candidates.map((t) => ({ task_id: t.task_id, task_no: t.task_no, name: t.name, status: t.status })),
      });
    }
    if (all.some((task) => !isLegacy(task))) {
      throw new ConflictException('该工位关联改善任务，但当前用户无权访问；请联系任务负责人');
    }
    const legacy = readable.find(isLegacy);
    return legacy ? scopeOf(legacy, 'legacy-fallback') : NO_SCOPE;
  }

  private async resolveAggregateStation(user: AuthUser, stationId: string): Promise<TaskScope> {
    return this.guardAuto(async () => {
      const station = await this.ds.getRepository(Station).findOne({
        where: { station_id: stationId, tenant_id: user.tenantId },
      } as any);
      if (!station) return NO_SCOPE;
      const links = await this.ds.getRepository(TaskStation).find({
        where: { tenant_id: user.tenantId, station_id: stationId, membership_status: 'active' },
      } as any);
      const ids = [...new Set(links.map((l) => String(l.task_id)))];
      const tasks = ids.length ? await this.ds.getRepository(DecompositionTask).find({
        where: { tenant_id: user.tenantId, task_id: In(ids) },
      } as any) : [];
      const readable = await readableTasks(this.ds, tasks, user);
      const activeAll = tasks.filter(isActive);
      const active = readable.filter(isActive);
      if (active.length === 1) return scopeOf(active[0], 'inherited');
      if (active.length > 1) {
        // 多任务共享工位是合法数据形态：聚合读默认取最新任务，显式 task_id 由调用方传入
        return scopeOf(latestTask(active), 'inherited');
      }
      if (activeAll.length > 0) return BLOCKED_SCOPE;
      const all = await this.tasksOfLine(user.tenantId, station.line_id);
      const readableLineTasks = await readableTasks(this.ds, all, user);
      const legacy = readableLineTasks.find(isLegacy);
      if (!legacy && all.some(isLegacy)) return BLOCKED_SCOPE;
      return legacy ? scopeOf(legacy, 'legacy-fallback') : NO_SCOPE;
    });
  }

  private async tasksOfLine(tenantId: string, lineId: string): Promise<DecompositionTask[]> {
    return this.ds.getRepository(DecompositionTask).find({
      where: { tenant_id: tenantId, line_id: lineId },
    } as any);
  }

  /** 聚合上下文解析失败时阻断结果；禁止因数据库异常退化成未过滤数据 */
  private async guardAuto(fn: () => Promise<TaskScope>): Promise<TaskScope> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof ConflictException || e instanceof BadRequestException || e instanceof NotFoundException || e instanceof ForbiddenException) throw e;
      this.log.error(`任务上下文解析失败，聚合范围已阻断: ${(e as Error).message}`);
      return BLOCKED_SCOPE;
    }
  }
}
