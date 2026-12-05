import { BadRequestException, Controller, Get, Param, Query } from '@nestjs/common';
import { AnalysisService, AnalysisSource } from './analysis.service';
import { StationsService } from '../stations/stations.service';
import { RequirePermission } from '../../rbac/require-permission.decorator';
import { CurrentUser } from '../../rbac/current-user.decorator';
import { AuthUser } from '../../auth/auth-user.interface';

/**
 * 分析接口（MVP routes.js /api/stations/:id/analysis、/api/lines/:lineId/analysis 平移）。
 * GET 为即时计算（纯读，无副作用）→ 权限取 analysis:read。
 *
 * v3.55：读端点补资源级 ACL 守卫——分析结果含 CT/VA 判定/浪费类型，
 * 此前任何同租户用户可直接按 id 读取他人工位（产线级更是一次拿到整条线全部工位 CT）。
 */
@Controller('stations/:id/analysis')
export class StationAnalysisController {
  constructor(
    private readonly analysis: AnalysisService,
    private readonly stations: StationsService,
  ) {}

  @Get()
  @RequirePermission('analysis:read')
  async analyze(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Query('task_id') taskId?: string,
    @Query('source') source?: string,
  ) {
    await this.stations.assertReadableInTask(id, user, taskId);
    return this.analysis.analyzeStation(id, taskId, parseSource(source));
  }
}

@Controller('lines/:lineId/analysis')
export class LineAnalysisController {
  constructor(
    private readonly analysis: AnalysisService,
    private readonly stations: StationsService,
  ) {}

  /**
   * 产线分析（v3.55：按可见工位收口）。
   * 过滤发生在引擎计算之前 → balance_rate / totals / bottleneck 全部基于可见工位重算，
   * 不会以聚合值形式泄露他人工位结果。产线内无一工位可见 → 404。
   */
  @Get()
  @RequirePermission('analysis:read')
  async analyzeLine(
    @Param('lineId') lineId: string,
    @CurrentUser() user: AuthUser,
    @Query('task_id') taskId?: string,
    @Query('source') source?: string,
  ) {
    const visibleIds = taskId
      ? undefined
      : await this.stations.visibleStationIds(user.userId, user.roles, user.tenantId, user.dataScope);
    return this.analysis.analyzeLine(lineId, visibleIds, taskId, parseSource(source));
  }
}

/** 来源线参数：缺省 = 不过滤（legacy 全量，只读）；非法值 400 */
function parseSource(value?: string): AnalysisSource | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (value === 'manual' || value === 'ai_assisted') return value;
  throw new BadRequestException('source 仅支持 manual / ai_assisted');
}
