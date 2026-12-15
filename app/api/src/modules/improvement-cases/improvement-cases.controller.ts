import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ImprovementCasesService } from './improvement-cases.service';
import {
  CreateCaseDto, PromoteCasesDto, ReviewCaseDto, SaveCaseAttributionDto, UpdateActualsDto, UpdateCaseDto, VerifyCaseDto,
} from './dto';
import { RequirePermission } from '../../rbac/require-permission.decorator';
import { CurrentUser } from '../../rbac/current-user.decorator';
import { AuthUser } from '../../auth/auth-user.interface';
import { StationsService } from '../stations/stations.service';

/**
 * 改善闭环 Case 接口（阶段 1）。
 * 权限沿用现有域：读/建 = suggestion:generate；决策/回填/验证 = suggestion:status。
 * 资源级守卫按 Case 所属工位反查 → StationsService.assertReadable / assertWritable。
 */
@Controller('stations/:id/cases')
export class StationCasesController {
  constructor(
    private readonly cases: ImprovementCasesService,
    private readonly stations: StationsService,
  ) {}

  @Get()
  @RequirePermission('suggestion:generate')
  async list(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Query('task_id') taskId?: string,
    @Query('element_source') elementSource?: string,
    @Query('status') status?: string,
    @Query('producer') producer?: string,
    @Query('limit') limit?: string,
  ) {
    await this.stations.assertReadableInTask(id, user, taskId);
    return this.cases.list(id, { task_id: taskId, element_source: elementSource, status, producer, limit: Number(limit) });
  }

  @Post()
  @RequirePermission('suggestion:generate')
  async create(
    @Param('id') id: string,
    @Body() body: CreateCaseDto,
    @CurrentUser() user: AuthUser,
    @Query('task_id') taskId?: string,
  ) {
    const selectedTaskId = body.task_id ?? taskId;
    await this.stations.assertWritableInTask(id, user, selectedTaskId);
    return this.cases.create(id, { ...body, task_id: selectedTaskId }, user.username);
  }

  /** 生产者 1：规则候选 → Case（5W1H 为规则草稿，审核前补全） */
  @Post('from-rule')
  @HttpCode(200)
  @RequirePermission('suggestion:generate')
  async fromRule(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Query('source') source?: string,
    @Query('task_id') taskId?: string,
  ) {
    await this.stations.assertWritableInTask(id, user, taskId);
    return this.cases.createFromRule(id, String(source ?? ''), taskId, user.username);
  }

  /** 生产者 2/3：AI 建议 / 浪费识别明细 → Case（幂等 source_ref） */
  @Post('promote')
  @HttpCode(200)
  @RequirePermission('suggestion:generate')
  async promote(
    @Param('id') id: string,
    @Body() body: PromoteCasesDto,
    @CurrentUser() user: AuthUser,
    @Query('task_id') taskId?: string,
  ) {
    const selectedTaskId = body.task_id ?? taskId;
    await this.stations.assertWritableInTask(id, user, selectedTaskId);
    return this.cases.promote(id, { ...body, task_id: selectedTaskId }, user.username);
  }

  /** 批量重算 pending Case 的 priority/tier（同一工位/任务/来源线） */
  @Post('rescore')
  @HttpCode(200)
  @RequirePermission('suggestion:status')
  async rescore(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Query('task_id') taskId?: string,
    @Query('element_source') elementSource?: string,
  ) {
    await this.stations.assertWritableInTask(id, user, taskId);
    return this.cases.rescore(id, taskId, elementSource);
  }
}

@Controller('improvement-cases')
export class ImprovementCasesController {
  constructor(
    private readonly cases: ImprovementCasesService,
    private readonly stations: StationsService,
  ) {}

  private async assertWritable(caseId: string, user: AuthUser) {
    const stationId = await this.cases.stationIdOf(caseId);
    await this.stations.assertWritableInTask(stationId, user, await this.cases.taskIdOf(caseId));
  }

  /** 拒绝原因汇总（可先按工位过滤；跨工位查询仅返回本租户聚合，不泄露明细） */
  @Get('reject-summary')
  @RequirePermission('suggestion:generate')
  async rejectSummary(
    @CurrentUser() user: AuthUser,
    @Query('station_id') stationId?: string,
    @Query('task_id') taskId?: string,
    @Query('element_source') elementSource?: string,
  ) {
    if (taskId) await this.cases.assertTaskReadable(taskId, user);
    if (stationId) await this.stations.assertReadableInTask(stationId, user, taskId);
    return this.cases.rejectSummary({ station_id: stationId, task_id: taskId, element_source: elementSource });
  }

  @Get(':id')
  @RequirePermission('suggestion:generate')
  async detail(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    const stationId = await this.cases.stationIdOf(id);
    await this.stations.assertReadableInTask(stationId, user, await this.cases.taskIdOf(id));
    return this.cases.detail(id);
  }

  /** 人工决策：accepted（→ 写执行任务）/ rejected（AI 浪费 AW1–AW8 或其他 R1–R8 + 说明）/ ignored */
  @Post(':id/review')
  @HttpCode(200)
  @RequirePermission('suggestion:status')
  async review(@Param('id') id: string, @Body() body: ReviewCaseDto, @CurrentUser() user: AuthUser) {
    await this.assertWritable(id, user);
    return this.cases.review(id, body, user.username);
  }

  /** 实施回填：owner/due/actual_measure/actual_completed_at/actual_save_s */
  @Patch(':id/actuals')
  @RequirePermission('suggestion:status')
  async actuals(@Param('id') id: string, @Body() body: UpdateActualsDto, @CurrentUser() user: AuthUser) {
    await this.assertWritable(id, user);
    return this.cases.updateActuals(id, body, user.username);
  }

  /** pending Case 的人工补全（5W1H / ECRS / 动作经济 / 措施） */
  @Patch(':id')
  @RequirePermission('suggestion:status')
  async update(@Param('id') id: string, @Body() body: UpdateCaseDto, @CurrentUser() user: AuthUser) {
    await this.assertWritable(id, user);
    return this.cases.updatePending(id, body, user.username);
  }

  /** 人工效果确认：仅确认实际措施与实绩，不回填工位 CT */
  @Post(':id/verify')
  @HttpCode(200)
  @RequirePermission('suggestion:status')
  async verify(@Param('id') id: string, @Body() body: VerifyCaseDto, @CurrentUser() user: AuthUser) {
    await this.assertWritable(id, user);
    return this.cases.verify(id, body, user.username);
  }

  /** 保存人工确认的改善前后要素映射及对应复测版本 */
  @Patch(':id/attribution')
  @RequirePermission('suggestion:status')
  async saveAttribution(
    @Param('id') id: string,
    @Body() body: SaveCaseAttributionDto,
    @CurrentUser() user: AuthUser,
  ) {
    await this.assertWritable(id, user);
    return this.cases.saveAttribution(id, body, user.username);
  }

  /** 用已确认映射的后版要素标准工时回填 Case after_ct；不分摊工位净 ΔCT */
  @Post(':id/verify-comparison')
  @HttpCode(200)
  @RequirePermission('suggestion:status')
  async verifyComparison(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    await this.assertWritable(id, user);
    return this.cases.verifyComparison(id, user.username);
  }
}