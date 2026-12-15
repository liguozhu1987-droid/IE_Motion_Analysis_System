import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';
import { AuthUser } from '../../auth/auth-user.interface';
import { Element } from '../../entities/element.entity';
import { DecompositionTask } from '../../entities/decomposition-task.entity';
import { Line } from '../../entities/line.entity';
import { Station } from '../../entities/station.entity';
import { TaskStation } from '../../entities/task-station.entity';
import { ImprovementCase } from '../../entities/improvement-case.entity';
import { RulesService } from '../../core/rules/rules.service';
import { StationRepository, StationsService } from '../stations/stations.service';
import { AnalysisService } from '../analysis/analysis.service';
import { ImprovementRepository } from './improvement.repository';
import { getFactoryHourlyRate, pairElements } from './engine';
import { round1, round2 } from '../../core/shared/util';
import { TaskScopeService } from '../../core/task-scope/task-scope.service';
import { TaskScope } from '../../core/task-scope/task-scope';
import { currentTenantId } from '../../tenant/tenant-context';
import { LineScenarioRequestDto } from './line-scenario.dto';
import { estimateTaskLineBenefit, LineScenarioRow, summarizeLineScenario, TaskLineBenefit } from './line-scenario-engine';
import { TtlCache } from '../../core/shared/ttl-cache';
import { NO_CMC_PROJECT, resolveTaskProjectNumber } from '../decomposition-tasks/task-project-number';

export type ElementSource = 'manual' | 'ai_assisted';
type VersionLine = 'manual' | 'ai' | 'mixed';

interface VersionMeta {
  version: number;
  element_count: number;
  /** 版本内来源线：全 AI→ai，全手工→manual，两者都有→mixed（legacy，禁止参与对比） */
  line: VersionLine;
}

export interface CompareQuery {
  v1?: number | string;
  v2?: number | string;
  /** Phase 3 / D1：可选任务上下文；不传 → 自动继承 / legacy 回落 */
  task_id?: string;
  /** 预留：指定来源线（manual / ai_assisted）；缺省按同一来源线自动挑选最近两版 */
  source?: ElementSource | string;
}

type ScenarioSourceLine = 'manual' | 'ai';
type ScenarioBaselineOrigin = 'task' | 'original';

/**
 * 对比服务（MVP compare/service.js 1:1 平移）：
 * 三层配对 + ΔCT 权威口径 + 收益估算（参数未配置即阻断）。
 * 规则：仅对比存在的两个版本，默认最近两版（v(n) vs v(n+1)）。
 *
 * v3.67（2026-11-23）来源线隔离：
 *  - AI 自动分解与手工分解是两条并行基线，**不是**改善前后版本；
 *  - 默认只在同一来源线内挑选最近两版；跨线或混合版本直接 409；
 *  - 响应回带 source_line / available_lines，前端据此展示来源线选择。
 */
@Injectable()
export class CompareService {
  private readonly logger = new Logger(CompareService.name);
  private readonly stationRepo: StationRepository;
  private readonly impRepo: ImprovementRepository;
  private readonly lineScenarioCache: TtlCache;

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly analysis: AnalysisService,
    private readonly rules: RulesService,
    private readonly scope: TaskScopeService,
    private readonly stations: StationsService,
  ) {
    this.stationRepo = new StationRepository(ds);
    this.impRepo = new ImprovementRepository(ds);
    this.lineScenarioCache = new TtlCache({
      ttlMs: 5 * 60 * 1000,
      maxEntries: 128,
      label: 'line-scenario',
    });
  }

  private async lineScenarioFingerprint(taskId: string, tenantId: string) {
    const task = await this.ds.getRepository(DecompositionTask).findOne({
      where: { tenant_id: tenantId, task_id: taskId },
    } as any);
    if (!task) throw new NotFoundException('分解任务不存在');
    const line = await this.ds.getRepository(Line).findOne({
      where: { tenant_id: tenantId, line_id: task.line_id },
    } as any);
    const projectNumber = resolveTaskProjectNumber(task.project_no_snapshot, line?.product_project);
    const includeWithdrawn = ['closed', 'archived'].includes(String(task.status));
    const links = await this.ds.getRepository(TaskStation).find({
      where: {
        tenant_id: tenantId,
        task_id: taskId,
        ...(!includeWithdrawn ? { membership_status: 'active' } : {}),
      },
      order: { seq_no: 'ASC', station_id: 'ASC' },
    } as any);
    const stationIds = links.map((link) => String(link.station_id));
    if (stationIds.length === 0) throw new ConflictException('该改善任务尚无可比较工位');

    const versionRows = await this.ds.getRepository(Element)
      .createQueryBuilder('e')
      .select('e.station_id', 'station_id')
      .addSelect('MAX(e.bol_version)', 'latest_version')
      .addSelect('COUNT(*)', 'element_count')
      .addSelect('MAX(e.created_at)', 'latest_created_at')
      .where('e.tenant_id = :tenantId AND e.task_id = :taskId AND e.station_id IN (:...stationIds)', {
        tenantId, taskId, stationIds,
      })
      .groupBy('e.station_id')
      .getRawMany();
    const versionByStation = new Map<string, any>(
      (versionRows as any[]).map((row) => [String(row.station_id), row]),
    );
    const dataFingerprint = links.map((link) => {
      const row = versionByStation.get(String(link.station_id));
      const latestCreatedAt = row?.latest_created_at
        ? new Date(row.latest_created_at).toISOString()
        : '';
      return [
        link.station_id,
        link.bol_version,
        link.operation_mode,
        link.membership_status,
        row?.latest_version ?? '',
        row?.element_count ?? '',
        latestCreatedAt,
      ].join(':');
    }).join('|');
    return { stationIds, fingerprint: `${task.status}:${projectNumber ?? ''}:${dataFingerprint}` };
  }

  /** 该工位存在要素的版本列表（降序；含来源线判定；封存版本只读可对比） */
  private async listVersionMeta(stationId: string, tenantId: string, scope: TaskScope): Promise<VersionMeta[]> {
    const qb = this.ds.getRepository(Element)
      .createQueryBuilder('e')
      .select('e.bol_version', 'v')
      .addSelect('COUNT(*)', 'total')
      .addSelect("SUM(CASE WHEN e.source = 'ai_assisted' THEN 1 ELSE 0 END)", 'ai')
      .where('e.station_id = :sid AND e.tenant_id = :tid', { sid: stationId, tid: tenantId });
    // Phase 3：版本列表也必须按任务隔离，否则会列出其它任务才有的版本
    if (scope.task_id) qb.andWhere('e.task_id = :taskId', { taskId: scope.task_id });
    const rows = (await qb
      .groupBy('e.bol_version')
      .orderBy('e.bol_version', 'DESC')
      .getRawMany()) as any[];
    return rows.map((r) => {
      const total = Number(r.total ?? 0);
      const ai = Number(r.ai ?? 0);
      const line: VersionLine = total > 0 && ai === total ? 'ai' : ai === 0 ? 'manual' : 'mixed';
      return { version: Number(r.v), element_count: total, line };
    });
  }

  private static lineLabel(line: VersionLine): string {
    if (line === 'ai') return 'AI 自动分解';
    if (line === 'manual') return '手工分解';
    return '混合来源';
  }

  private static sourceOf(meta: VersionMeta): ElementSource | undefined {
    if (meta.line === 'ai') return 'ai_assisted';
    if (meta.line === 'manual') return 'manual';
    return undefined;
  }

  private mixedError(meta: VersionMeta): never {
    throw new ConflictException({
      message: `版本 v${meta.version} 同时包含 AI 与手工要素（legacy 混合版本），不能参与来源线对比。请先在分解工作台拆分为单一来源版本。`,
      code: 'MIXED_SOURCE_VERSION',
      version: meta.version,
    });
  }

  private crossSourceError(curr: VersionMeta, prev: VersionMeta): never {
    throw new ConflictException({
      message: `AI 自动分解与手工分解是两条并行的分解线，不能作为改善前后版本对比（v${prev.version}=${CompareService.lineLabel(prev.line)}，v${curr.version}=${CompareService.lineLabel(curr.line)}）。请在同一来源线内选择两个版本。`,
      code: 'CROSS_SOURCE_COMPARE',
      prev_line: prev.line,
      curr_line: curr.line,
    });
  }

  private availableLines(versions: VersionMeta[]) {
    return (['manual', 'ai'] as const)
      .map((line) => {
        const list = versions.filter((v) => v.line === line).map((v) => v.version);
        return {
          line,
          source: line === 'ai' ? 'ai_assisted' : 'manual',
          label: CompareService.lineLabel(line),
          versions: list,
          count: list.length,
          latest_version: list[0] ?? null,
        };
      })
      .filter((x) => x.count > 0);
  }

  async compareVersions(stationId: string, query: CompareQuery = {}) {
    const station = await this.stationRepo.findOne({ station_id: stationId });
    if (!station) throw new NotFoundException(`工位 ${stationId} 不存在`);

    const scope = await this.scope.resolveCurrent(stationId, query.task_id);
    const versions = await this.listVersionMeta(stationId, station.tenant_id, scope);
    if (versions.length < 2) {
      throw new ConflictException('该工位尚无复测版本，无法对比');
    }

    const byVersion = new Map<number, VersionMeta>(versions.map((v) => [v.version, v]));
    const metaOf = (v: number): VersionMeta | undefined => byVersion.get(v);
    const lineList = (line: 'manual' | 'ai') => versions.filter((v) => v.line === line);

    const requestedSource: 'manual' | 'ai' | null =
      query.source === 'ai_assisted' ? 'ai'
        : query.source === 'manual' ? 'manual'
          : null;

    const hasV1 = query.v1 !== undefined && query.v1 !== null && String(query.v1) !== '';
    const hasV2 = query.v2 !== undefined && query.v2 !== null && String(query.v2) !== '';

    let currV: number;
    let prevV: number;

    if (hasV1 || hasV2) {
      const explicitV1 = hasV1 ? Number(query.v1) : null;
      const explicitV2 = hasV2 ? Number(query.v2) : null;

      if (explicitV1 !== null) {
        const m = metaOf(explicitV1);
        if (!m) throw new NotFoundException(`版本 v${explicitV1} 不存在`);
        if (m.line === 'mixed') this.mixedError(m);
        currV = explicitV1;
      } else {
        currV = NaN;
      }

      if (explicitV2 !== null) {
        const m = metaOf(explicitV2);
        if (!m) throw new NotFoundException(`版本 v${explicitV2} 不存在`);
        if (m.line === 'mixed') this.mixedError(m);
        prevV = explicitV2;
      } else {
        prevV = NaN;
      }

      // 只给一侧时，在它同一条来源线内补另一侧（优先相邻、方向合理）
      if (explicitV1 !== null && explicitV2 === null) {
        const m = metaOf(currV)!;
        const siblings = lineList(m.line as 'manual' | 'ai')
          .filter((v) => v.version !== currV)
          .sort((a, b) => b.version - a.version);
        const picked = siblings.find((v) => v.version < currV) ?? siblings[0];
        if (!picked) {
          throw new ConflictException({
            message: `该工位在「${CompareService.lineLabel(m.line)}」来源线只有一个版本，无法对比。`,
            code: 'SOURCE_NO_RETEST',
            source_line: m.line,
            available_lines: this.availableLines(versions),
          });
        }
        prevV = picked.version;
      } else if (explicitV2 !== null && explicitV1 === null) {
        const m = metaOf(prevV)!;
        const siblings = lineList(m.line as 'manual' | 'ai')
          .filter((v) => v.version !== prevV)
          .sort((a, b) => a.version - b.version);
        const picked = siblings.find((v) => v.version > prevV) ?? siblings[0];
        if (!picked) {
          throw new ConflictException({
            message: `该工位在「${CompareService.lineLabel(m.line)}」来源线只有一个版本，无法对比。`,
            code: 'SOURCE_NO_RETEST',
            source_line: m.line,
            available_lines: this.availableLines(versions),
          });
        }
        currV = picked.version;
      }
    } else {
      // 默认：只在同一来源线内挑最近两版；优先最新线，其次另一条线
      let selected: 'manual' | 'ai' | null = requestedSource;
      if (!selected) {
        const linesWithPair = (['ai', 'manual'] as const)
          .filter((line) => lineList(line).length >= 2)
          .sort((a, b) => {
            const ta = Math.max(...lineList(a).map((v) => v.version));
            const tb = Math.max(...lineList(b).map((v) => v.version));
            return tb - ta;
          });
        if (linesWithPair.length > 0) {
          selected = linesWithPair[0];
        } else {
          const nonMixed = versions.find((v) => v.line !== 'mixed');
          if (!nonMixed) this.mixedError(versions[0]);
          selected = nonMixed.line as 'manual' | 'ai';
        }
      }
      const list = lineList(selected);
      if (list.length < 2) {
        throw new ConflictException({
          message: `该工位在「${CompareService.lineLabel(selected)}」来源线尚无复测版本，无法对比。请在同一来源线内先完成一次复测。`,
          code: 'SOURCE_NO_RETEST',
          source_line: selected,
          available_lines: this.availableLines(versions),
        });
      }
      currV = list[0].version;
      prevV = list[1].version;
    }

    const currMeta = metaOf(currV)!;
    const prevMeta = metaOf(prevV)!;
    if (currV === prevV) {
      throw new ConflictException({ message: '当前版本与对比版本不能相同', code: 'SAME_VERSION' });
    }
    if (currMeta.line === 'mixed') this.mixedError(currMeta);
    if (prevMeta.line === 'mixed') this.mixedError(prevMeta);
    if (currMeta.line !== prevMeta.line) this.crossSourceError(currMeta, prevMeta);
    if (requestedSource && currMeta.line !== requestedSource) {
      throw new ConflictException({
        message: `所选版本不属于「${CompareService.lineLabel(requestedSource)}」来源线。`,
        code: 'SOURCE_MISMATCH',
        requested_source: requestedSource,
        actual_line: currMeta.line,
        available_lines: this.availableLines(versions),
      });
    }

    const prevAnalysis = await this.analysis.analyzeStationAtVersion(
      station, prevV, scope.task_id, CompareService.sourceOf(prevMeta),
    );
    const currAnalysis = await this.analysis.analyzeStationAtVersion(
      station, currV, scope.task_id, CompareService.sourceOf(currMeta),
    );
    const prevActive = prevAnalysis.elements.filter((el: any) => Number(el.outlier_flag) === 0);
    const currActive = currAnalysis.elements.filter((el: any) => Number(el.outlier_flag) === 0);

    // 已采纳建议引用过的要素ID（前端标注"已被建议覆盖"）；按任务隔离，避免跨任务误标
    const impWhere: Record<string, unknown> = { station_id: stationId };
    if (scope.task_id) impWhere.task_id = scope.task_id;
    const improvements = await this.impRepo.find(impWhere as any);
    const referenced = new Set<string>();
    for (const imp of improvements) {
      for (const id of String(imp.element_ids ?? '').split(',')) {
        if (id.trim()) referenced.add(id.trim());
      }
    }

    const { pairs, added, removed, pairing_rate: pairingRate } = pairElements(prevActive, currActive, referenced);

    const ctPrev = prevAnalysis.metrics.ct;
    const ctCurr = currAnalysis.metrics.ct;
    const deltaCt = round2(ctPrev - ctCurr);

    return {
      station: { station_id: station.station_id, station_code: station.station_code, name: station.name, line_id: station.line_id, tt_s: station.tt },
      /** 本次对比所属来源线（ai / manual）；两条线不混合 */
      source_line: currMeta.line,
      available_lines: this.availableLines(versions),
      prev: {
        version: prevV, ct: ctPrev, metrics: prevAnalysis.metrics,
        element_count: prevActive.length, line: prevMeta.line,
        cycle_metrics: prevAnalysis.cycle_metrics ?? null,
      },
      curr: {
        version: currV, ct: ctCurr, metrics: currAnalysis.metrics,
        element_count: currActive.length, line: currMeta.line,
        cycle_metrics: currAnalysis.cycle_metrics ?? null,
      },
      delta_ct: deltaCt,
      pairing_rate: pairingRate,
      pairs,
      added,
      removed,
      warnings: pairingRate < 60 ? ['前后要素配对率低于60%，建议以工位级对比（ΔCT）为准'] : [],
    };
  }

  /** 一页对比报告数据（前端 window.print 导出 PDF/PPT 截图） */
  async buildCompareReport(stationId: string, query: CompareQuery = {}) {
    const data = await this.compareVersions(stationId, query);

    const improvements = await this.impRepo.find({ station_id: stationId });
    const stats: Record<string, number> = { 待实施: 0, 进行中: 0, 已完成: 0, 已验证: 0 };
    for (const imp of improvements) stats[imp.status] = (stats[imp.status] ?? 0) + 1;
    const wasteRemoved = data.pairs
      .filter((p: any) => p.quality === 'unmatched' && /持住|延迟|寻找|检查|移物|休息/.test(p.prev.desc)).length;

    return {
      header: {
        line_id: data.station.line_id,
        station_id: data.station.station_id,
        station_name: data.station.name,
        prev_version: data.prev.version,
        curr_version: data.curr.version,
        source_line: data.source_line,
        generated_at: new Date().toISOString(),
      },
      kpi: {
        prev_ct: data.prev.ct,
        curr_ct: data.curr.ct,
        delta_ct: data.delta_ct,
        delta_pct: data.prev.ct > 0 ? round1((data.delta_ct / data.prev.ct) * 100) : 0,
        va_pct_prev: data.prev.metrics.va_pct,
        va_pct_curr: data.curr.metrics.va_pct,
        nva_pct_prev: data.prev.metrics.nva_pct,
        nva_pct_curr: data.curr.metrics.nva_pct,
        pairing_rate: data.pairing_rate,
        improvement_stats: stats,
        removed_elements: wasteRemoved,
      },
      pairs: data.pairs,
      added: data.added,
      removed: data.removed,
      warnings: data.warnings,
      signatures: ['IE工程师：', '主管抽审：', '日期：'],
    };
  }

  async lineScenarioOptions(anchorStationId: string, taskId: string, user: AuthUser) {
    const options = await this.prepareLineScenarioOptions(anchorStationId, taskId, user);
    return {
      ...options,
      stations: options.stations.map(({ baseline_source_task_id: _sourceTaskId, operation_mode: _operationMode, ...station }) => station),
    };
  }

  private async prepareLineScenarioOptions(anchorStationId: string, taskId: string, user: AuthUser) {
    const scope = await this.scope.resolveCurrent(anchorStationId, taskId);
    if (!scope.task_id) throw new BadRequestException('产线场景比较必须指定有效改善任务');
    const tenantId = currentTenantId() ?? 'DEFAULT';
    const task = await this.ds.getRepository(DecompositionTask).findOne({
      where: { tenant_id: tenantId, task_id: scope.task_id },
    } as any);
    if (!task) throw new NotFoundException('分解任务不存在');
    const line = await this.ds.getRepository(Line).findOne({
      where: { tenant_id: tenantId, line_id: task.line_id },
    } as any);
    const projectNumber = resolveTaskProjectNumber(task.project_no_snapshot, line?.product_project);

    const includeWithdrawn = ['closed', 'archived'].includes(String(task.status));
    const links = await this.ds.getRepository(TaskStation).find({
      where: {
        tenant_id: tenantId,
        task_id: scope.task_id,
        ...(!includeWithdrawn ? { membership_status: 'active' } : {}),
      },
      order: { seq_no: 'ASC', station_id: 'ASC' },
    } as any);
    if (links.length === 0) throw new ConflictException('该改善任务尚无可比较工位');
    if (!links.some((link) => link.station_id === anchorStationId)) {
      throw new NotFoundException(`工位 ${anchorStationId} 不属于该改善任务`);
    }
    for (const link of links) {
      await this.stations.assertReadableInTask(String(link.station_id), user, scope.task_id);
    }

    const stationIds = links.map((link) => String(link.station_id));
    const [stations, versionRows] = await Promise.all([
      this.ds.getRepository(Station).find({
        where: { tenant_id: tenantId, station_id: In(stationIds) },
      } as any),
      this.ds.getRepository(Element)
        .createQueryBuilder('e')
        .select('e.station_id', 'station_id')
        .addSelect('e.bol_version', 'version')
        .addSelect('COUNT(*)', 'element_count')
        .addSelect("SUM(CASE WHEN e.source = 'ai_assisted' THEN 1 ELSE 0 END)", 'ai_count')
        .where('e.tenant_id = :tenantId AND e.task_id = :taskId AND e.station_id IN (:...stationIds)', {
          tenantId, taskId: scope.task_id, stationIds,
        })
        .groupBy('e.station_id')
        .addGroupBy('e.bol_version')
        .getRawMany(),
    ]);

    const stationById = new Map(stations.map((station) => [station.station_id, station]));
    const versionsByStation = new Map<string, VersionMeta[]>();
    for (const row of versionRows as any[]) {
      const count = Number(row.element_count ?? 0);
      const aiCount = Number(row.ai_count ?? 0);
      const version: VersionMeta = {
        version: Number(row.version),
        element_count: count,
        line: count > 0 && aiCount === count ? 'ai' : aiCount === 0 ? 'manual' : 'mixed',
      };
      const list = versionsByStation.get(String(row.station_id)) ?? [];
      list.push(version);
      versionsByStation.set(String(row.station_id), list);
    }

    const missingTaskBaselines = links.filter((link) =>
      !(versionsByStation.get(String(link.station_id)) ?? [])
        .some((item) => item.version === Number(link.bol_version)));
    let originalTask: DecompositionTask | null = null;
    const originalVersionsByStation = new Map<string, VersionMeta[]>();
    const originalStationIds = new Set<string>();
    if (missingTaskBaselines.length > 0) {
      const legacyTasks = await this.ds.getRepository(DecompositionTask).find({
        where: { tenant_id: tenantId, line_id: task.line_id, round_type: 'legacy' },
      } as any);
      if (legacyTasks.length > 1) {
        throw new ConflictException(`产线 ${task.line_id} 存在多个历史归集任务，无法确定原始 BOL 来源`);
      }
      originalTask = legacyTasks[0] ?? null;
      if (originalTask) {
        const missingStationIds = missingTaskBaselines.map((link) => String(link.station_id));
        const originalLinks = await this.ds.getRepository(TaskStation).find({
          where: {
            tenant_id: tenantId,
            task_id: originalTask.task_id,
            station_id: In(missingStationIds),
            membership_status: 'active',
          },
        } as any);
        for (const link of originalLinks) originalStationIds.add(String(link.station_id));

        const originalVersionRows = await this.ds.getRepository(Element)
          .createQueryBuilder('e')
          .select('e.station_id', 'station_id')
          .addSelect('e.bol_version', 'version')
          .addSelect('COUNT(*)', 'element_count')
          .addSelect("SUM(CASE WHEN e.source = 'ai_assisted' THEN 1 ELSE 0 END)", 'ai_count')
          .where('e.tenant_id = :tenantId AND e.task_id = :taskId AND e.station_id IN (:...stationIds)', {
            tenantId, taskId: originalTask.task_id, stationIds: missingStationIds,
          })
          .groupBy('e.station_id')
          .addGroupBy('e.bol_version')
          .getRawMany();
        for (const row of originalVersionRows as any[]) {
          const count = Number(row.element_count ?? 0);
          const aiCount = Number(row.ai_count ?? 0);
          const version: VersionMeta = {
            version: Number(row.version),
            element_count: count,
            line: count > 0 && aiCount === count ? 'ai' : aiCount === 0 ? 'manual' : 'mixed',
          };
          const list = originalVersionsByStation.get(String(row.station_id)) ?? [];
          list.push(version);
          originalVersionsByStation.set(String(row.station_id), list);
        }
      }
    }

    if (originalTask) {
      for (const link of missingTaskBaselines) {
        if (originalStationIds.has(String(link.station_id))) {
          await this.stations.assertReadableInTask(String(link.station_id), user, originalTask.task_id);
        }
      }
    }

    const baselineLines = new Set<ScenarioSourceLine>();
    const prepared = links.map((link) => {
      const station = stationById.get(String(link.station_id));
      if (!station) throw new NotFoundException(`任务工位 ${link.station_id} 不存在`);
      if (String(station.line_id) !== String(task.line_id)) {
        throw new ConflictException(`工位 ${station.station_code} 不属于任务产线，不能汇总为同一产线场景`);
      }

      const baselineVersion = Number(link.bol_version);
      const versions = versionsByStation.get(String(link.station_id)) ?? [];
      const taskBaseline = versions.find((item) => item.version === baselineVersion);
      const originalBaseline = originalTask && originalStationIds.has(String(link.station_id))
        ? (originalVersionsByStation.get(String(link.station_id)) ?? [])
          .find((item) => item.version === baselineVersion)
        : undefined;
      const baseline = taskBaseline ?? originalBaseline;
      const baselineOrigin: ScenarioBaselineOrigin = taskBaseline ? 'task' : 'original';
      const baselineSourceTaskId = taskBaseline ? scope.task_id : originalTask?.task_id;
      if (!baseline || !baselineSourceTaskId) {
        throw new ConflictException(
          `工位 ${link.station_code_snapshot || station.station_code} 的锁定基线 v${baselineVersion} 在任务和原始 BOL 中都没有可比较的要素数据`,
        );
      }
      if (baseline.line === 'mixed') {
        const sourceName = baselineOrigin === 'original' ? '原始 BOL' : '任务基线';
        throw new ConflictException(`工位 ${link.station_code_snapshot || station.station_code} 的${sourceName} v${baselineVersion} 混有 AI 与手工要素，不能参与同源产线比较`);
      }
      baselineLines.add(baseline.line);
      return {
        link,
        station,
        baselineVersion,
        baseline,
        baselineOrigin,
        baselineSourceTaskId,
        versions,
      };
    });

    if (baselineLines.size !== 1) {
      throw new ConflictException('任务锁定基线包含不同来源线，不能混合比较；请先统一为 AI 线或手工线基线');
    }
    const sourceLine = [...baselineLines][0];
    const source: ElementSource = sourceLine === 'ai' ? 'ai_assisted' : 'manual';
    const linkedCases = await this.ds.getRepository(ImprovementCase)
      .createQueryBuilder('c')
      .select([
        'c.case_id',
        'c.tenant_id',
        'c.task_id',
        'c.station_id',
        'c.bol_version',
        'c.element_source',
        'c.measure',
        'c.status',
        'c.element_ids',
        'c.actual_completed_at',
        'c.verified_at',
        'c.before_ct',
        'c.after_ct',
        'c.after_bol_version',
        'c.element_mapping_json',
        'c.attribution_confirmed_by',
        'c.attribution_confirmed_at',
        'c.priority',
        'c.created_at',
      ])
      .where('c.tenant_id = :tenantId', { tenantId })
      .andWhere('c.task_id = :taskId', { taskId: scope.task_id })
      .andWhere('c.station_id IN (:...stationIds)', { stationIds })
      .andWhere('c.element_source = :source', { source })
      .orderBy('c.priority', 'DESC')
      .addOrderBy('c.created_at', 'DESC')
      .getMany();
    const casesByBaseline = new Map<string, ImprovementCase[]>();
    for (const linkedCase of linkedCases) {
      const key = `${linkedCase.station_id}:${Number(linkedCase.bol_version)}`;
      casesByBaseline.set(key, [...(casesByBaseline.get(key) ?? []), linkedCase]);
    }

    return {
      task: {
        task_id: task.task_id,
        task_no: task.task_no,
        name: task.name,
        line_id: task.line_id,
        project_number: projectNumber,
        no_project: task.project_no_snapshot === NO_CMC_PROJECT,
      },
      source_line: sourceLine,
      source,
      stations: prepared.map(({ link, station, baselineVersion, baselineOrigin, baselineSourceTaskId, versions }) => ({
        station_id: station.station_id,
        station_code: link.station_code_snapshot || station.station_code,
        station_name: link.station_name_snapshot || station.name,
        seq_no: Number(link.seq_no) || 0,
        baseline_version: baselineVersion,
        baseline_origin: baselineOrigin,
        baseline_source_task_id: baselineSourceTaskId,
        operation_mode: link.operation_mode,
        linked_measures: (casesByBaseline.get(`${station.station_id}:${baselineVersion}`) ?? []).map((linkedCase) => {
          if (!['pending', 'accepted', 'rejected', 'ignored'].includes(linkedCase.status)) {
            throw new ConflictException(`Case ${linkedCase.case_id} 的状态无效，无法显示改善措施状态`);
          }
          let elementIds: unknown = [];
          let elementMappings: unknown = null;
          try {
            elementIds = linkedCase.element_ids ? JSON.parse(linkedCase.element_ids) : [];
            elementMappings = linkedCase.element_mapping_json ? JSON.parse(linkedCase.element_mapping_json) : null;
          } catch {
            throw new ConflictException(`Case ${linkedCase.case_id} 的要素归因数据无效，无法显示`);
          }
          if (!Array.isArray(elementIds) || (elementMappings !== null && !Array.isArray(elementMappings))) {
            throw new ConflictException(`Case ${linkedCase.case_id} 的要素归因数据格式无效，无法显示`);
          }
          return {
            case_id: linkedCase.case_id,
            measure: linkedCase.measure,
            status: linkedCase.status,
            element_ids: elementIds,
            actual_completed_at: linkedCase.actual_completed_at,
            verified_at: linkedCase.verified_at,
            before_ct: linkedCase.before_ct === null || linkedCase.before_ct === undefined
              ? null : Number(linkedCase.before_ct),
            after_ct: linkedCase.after_ct === null || linkedCase.after_ct === undefined
              ? null : Number(linkedCase.after_ct),
            after_bol_version: linkedCase.after_bol_version === null || linkedCase.after_bol_version === undefined
              ? null : Number(linkedCase.after_bol_version),
            element_mappings: elementMappings,
            attribution_confirmed_by: linkedCase.attribution_confirmed_by ?? null,
            attribution_confirmed_at: linkedCase.attribution_confirmed_at ?? null,
          };
        }),
        available_versions: [
          baselineVersion,
          ...versions
            .filter((item) => item.line === sourceLine && item.version > baselineVersion)
            .map((item) => item.version)
            .sort((a, b) => a - b),
        ],
      })),
    };
  }

  async buildLineScenario(anchorStationId: string, taskId: string, input: LineScenarioRequestDto, user: AuthUser) {
    const scope = await this.scope.resolveCurrent(anchorStationId, taskId);
    if (!scope.task_id) throw new BadRequestException('产线场景比较必须指定有效改善任务');
    const tenantId = currentTenantId() ?? 'DEFAULT';
    const { stationIds, fingerprint } = await this.lineScenarioFingerprint(scope.task_id, tenantId);
    for (const stationId of stationIds) {
      await this.stations.assertReadableInTask(stationId, user, scope.task_id);
    }
    const selections = [...input.selections]
      .sort((a, b) => a.station_id.localeCompare(b.station_id))
      .map((selection) => `${selection.station_id}:${selection.after_version}`)
      .join('|');
    const cacheKey = [tenantId, scope.task_id, input.source, fingerprint, selections].join('::');
    const cached = await this.lineScenarioCache.resolve(cacheKey, () =>
      this.computeLineScenario(anchorStationId, taskId, input, user));
    return cached.value;
  }

  private async taskLineBenefit(
    task: { task_id: string; line_id: string; project_number: string | null; no_project?: boolean },
    savedSecondsPerUnit: number,
  ): Promise<{ benefit: TaskLineBenefit | null; warnings: string[] }> {
    const warnings: string[] = [];
    const line = await this.ds.getRepository(Line).findOne({
      where: { tenant_id: currentTenantId() ?? 'DEFAULT', line_id: task.line_id },
    });
    const rate = getFactoryHourlyRate(this.rules.getActive('benefit_params').json, line?.factory_code);
    if (!rate) {
      const factoryLabel = line?.factory_code ? `工厂 ${line.factory_code}` : `产线 ${task.line_id} 未关联 CMC 工厂`;
      warnings.push(`${factoryLabel} 未配置有效小时费率，已计算的年节省工时不计金额。`);
    }

    const volumeYear = new Date().getFullYear() + 1;
    const projectNumber = task.no_project
      ? null
      : resolveTaskProjectNumber(task.project_number, line?.product_project);
    let annualVolume: number | null = null;
    if (!projectNumber) {
      warnings.push(task.no_project
        ? '该任务创建时已明确选择无 CMC 项目，无法读取 CBCO 年度 Volume，未计算年节省工时与金额。'
        : '当前改善任务未绑定有效项目号，无法读取 CBCO 年度 Volume，未计算年节省工时与金额。');
    } else {
      try {
        const rows = await this.ds.query(
          `SELECT TOP 1 [Volume] AS volume
           FROM CMC.dbo.cbco_records
           WHERE program_number = @0 AND [Year] = @1
           ORDER BY id DESC`,
          [projectNumber, volumeYear],
        ) as Array<{ volume: number | string | null }>;
        const rawVolume = rows[0]?.volume;
        if (rawVolume === null || rawVolume === undefined
          || (typeof rawVolume === 'string' && rawVolume.trim() === '')) {
          warnings.push(`CMC 未找到项目 ${projectNumber} 的 ${volumeYear} 年 Volume，未计算年节省工时与金额。`);
        } else {
          const parsedVolume = Number(rawVolume);
          if (!Number.isFinite(parsedVolume) || parsedVolume < 0) {
            warnings.push(`CMC 项目 ${projectNumber} 的 ${volumeYear} 年 Volume 无效，未计算年节省工时与金额。`);
          } else {
            annualVolume = parsedVolume;
          }
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        this.logger.warn(`CMC 年度 Volume 查询失败（task=${task.task_id}, year=${volumeYear}）: ${detail}`);
        warnings.push(`CMC 查询不可用，无法读取 ${volumeYear} 年 CBCO Volume，未计算年节省工时与金额。`);
      }
    }

    if (annualVolume === null) return { benefit: null, warnings };
    return {
      benefit: estimateTaskLineBenefit(
        savedSecondsPerUnit,
        annualVolume,
        rate?.rate_yuan_per_hour ?? null,
        volumeYear,
      ),
      warnings,
    };
  }

  private async compareScenarioAnalyses(
    stationId: string,
    taskId: string,
    before: { elements: any[] },
    after: { elements: any[] },
  ) {
    const improvements = await this.impRepo.find({ station_id: stationId, task_id: taskId });
    const referenced = new Set<string>();
    for (const improvement of improvements) {
      for (const id of String(improvement.element_ids ?? '').split(',')) {
        if (id.trim()) referenced.add(id.trim());
      }
    }
    const beforeActive = before.elements.filter((element) => Number(element.outlier_flag) === 0);
    const afterActive = after.elements.filter((element) => Number(element.outlier_flag) === 0);
    const { pairs, added, removed, pairing_rate } = pairElements(beforeActive, afterActive, referenced);
    return { pairing_rate, pairs, added, removed, warnings: [] };
  }

  private async computeLineScenario(anchorStationId: string, taskId: string, input: LineScenarioRequestDto, user: AuthUser) {
    const options = await this.prepareLineScenarioOptions(anchorStationId, taskId, user);
    if (input.source !== options.source) {
      throw new ConflictException('所选来源线与任务锁定基线不一致，不能跨来源线比较');
    }
    const selections = new Map<string, number>();
    for (const selection of input.selections) {
      if (selections.has(selection.station_id)) {
        throw new BadRequestException(`工位 ${selection.station_id} 重复选择`);
      }
      selections.set(selection.station_id, Number(selection.after_version));
    }
    const allowedStations = new Set(options.stations.map((station) => station.station_id));
    for (const stationId of selections.keys()) {
      if (!allowedStations.has(stationId)) throw new BadRequestException(`工位 ${stationId} 不属于该改善任务`);
    }
    if (selections.size !== allowedStations.size) {
      throw new BadRequestException('必须为任务中的每个工位明确选择复测版本或沿用基线');
    }

    const rows: LineScenarioRow[] = [];
    for (const stationOption of options.stations) {
      const afterVersion = selections.get(stationOption.station_id)!;
      if (!stationOption.available_versions.includes(afterVersion)) {
        throw new ConflictException(`工位 ${stationOption.station_code} 的 v${afterVersion} 不是同源的有效改善后版本`);
      }
      const station = await this.stationRepo.findOne({ station_id: stationOption.station_id });
      if (!station) throw new NotFoundException(`工位 ${stationOption.station_code} 不存在`);

      const crossTaskBaseline = stationOption.baseline_source_task_id !== taskId;
      let compared: Awaited<ReturnType<CompareService['compareVersions']>> | null = null;
      let baselineAnalysis: any;
      let afterAnalysis: any;
      let crossTaskElementComparison: Awaited<ReturnType<CompareService['compareScenarioAnalyses']>> | null = null;
      if (crossTaskBaseline) {
        baselineAnalysis = await this.analysis.analyzeStationAtVersion(
          station, stationOption.baseline_version, stationOption.baseline_source_task_id,
          options.source, stationOption.operation_mode,
        );
        afterAnalysis = afterVersion === stationOption.baseline_version
          ? baselineAnalysis
          : await this.analysis.analyzeStationAtVersion(
            station, afterVersion, taskId, options.source, stationOption.operation_mode,
          );
        if (afterVersion !== stationOption.baseline_version) {
          crossTaskElementComparison = await this.compareScenarioAnalyses(
            stationOption.station_id, taskId, baselineAnalysis, afterAnalysis,
          );
        }
      } else {
        compared = afterVersion === stationOption.baseline_version
          ? null
          : await this.compareVersions(stationOption.station_id, {
            v1: afterVersion,
            v2: stationOption.baseline_version,
            task_id: taskId,
            source: options.source,
          });
        baselineAnalysis = compared
          ? compared.prev
          : await this.analysis.analyzeStationAtVersion(
            station, stationOption.baseline_version, taskId, options.source,
          );
        afterAnalysis = compared
          ? compared.curr
          : baselineAnalysis;
      }
      const beforeMetrics = baselineAnalysis.metrics;
      const afterMetrics = afterAnalysis.metrics;
      if (Number(beforeMetrics.ct) <= 0 || Number(beforeMetrics.element_count) <= 0) {
        throw new ConflictException(`工位 ${stationOption.station_code} 的基线没有有效标准 CT，无法计算产线场景`);
      }
      if (Number(afterMetrics.ct) <= 0 || Number(afterMetrics.element_count) <= 0) {
        throw new ConflictException(`工位 ${stationOption.station_code} 的改善后 v${afterVersion} 没有有效标准 CT，不能纳入产线场景`);
      }

      rows.push({
        station_id: stationOption.station_id,
        station_code: stationOption.station_code,
        station_name: stationOption.station_name,
        seq_no: stationOption.seq_no,
        baseline_version: stationOption.baseline_version,
        baseline_origin: stationOption.baseline_origin,
        after_version: afterVersion,
        status: compared || crossTaskElementComparison ? 'retested' : 'reused',
        before: {
          ct: round2(Number(beforeMetrics.ct)),
          va: round2(Number(beforeMetrics.va)),
          rnva: round2(Number(beforeMetrics.rnva)),
          nva: round2(Number(beforeMetrics.nva)),
        },
        after: {
          ct: round2(Number(afterMetrics.ct)),
          va: round2(Number(afterMetrics.va)),
          rnva: round2(Number(afterMetrics.rnva)),
          nva: round2(Number(afterMetrics.nva)),
        },
        quality: {
          before: {
            sample_count: baselineAnalysis.cycle_metrics?.sample_count ?? null,
            outlier_count: Number(beforeMetrics.outlier_count) || 0,
          },
          after: {
            sample_count: afterAnalysis.cycle_metrics?.sample_count ?? null,
            outlier_count: Number(afterMetrics.outlier_count) || 0,
          },
        },
        delta_ct: round2(Number(beforeMetrics.ct) - Number(afterMetrics.ct)),
        element_comparison: compared ? {
          pairing_rate: compared.pairing_rate,
          pairs: compared.pairs,
          added: compared.added,
          removed: compared.removed,
          warnings: compared.warnings,
        } : crossTaskElementComparison,
      });
    }

    const summary = summarizeLineScenario(rows);
    const scenarioKind = summary.coverage.reused_count > 0 ? 'mixed_retest_and_baseline' : 'fully_retested';
    const taskBenefit = await this.taskLineBenefit(options.task, summary.delta.bottleneck_ct_s);
    return {
      task: options.task,
      source_line: options.source_line,
      source: options.source,
      scenario_kind: scenarioKind,
      generated_at: new Date().toISOString(),
      ...summary,
      benefit: taskBenefit.benefit,
      rows: rows.sort((a, b) => a.seq_no - b.seq_no || a.station_id.localeCompare(b.station_id)),
      warnings: [
        ...(summary.coverage.reused_count > 0
          ? ['改善后为“复测工位 + 沿用基线工位”的产线场景，不代表全线改善后实测。']
          : []),
        ...(options.stations.some((station) => station.baseline_origin === 'original')
          ? [`${options.stations.filter((station) => station.baseline_origin === 'original').length} 个工位缺少任务内锁定基线快照，改善前按锁定版本读取对应原始 BOL；未标记为本任务复测。`]
          : []),
        ...taskBenefit.warnings,
      ],
    };
  }
}
