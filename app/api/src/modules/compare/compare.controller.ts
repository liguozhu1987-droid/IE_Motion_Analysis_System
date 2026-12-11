import { BadRequestException, Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { CompareService } from './compare.service';
import { StationsService } from '../stations/stations.service';
import { RequirePermission } from '../../rbac/require-permission.decorator';
import { CurrentUser } from '../../rbac/current-user.decorator';
import { AuthUser } from '../../auth/auth-user.interface';
import { LineScenarioRequestDto } from './line-scenario.dto';

/**
 * 对比接口（MVP routes.js /api/stations/:id/compare、/compare/report 平移）。
 * v1=当前版（默认最新）、v2=对比版（默认次新）；历史版本可查看不可再对比。
 *
 * v3.55：读端点补资源级 ACL 守卫——对比结果含两版 CT/VA/收益估算。
 */
@Controller('stations/:id/compare')
export class CompareController {
  constructor(
    private readonly compare: CompareService,
    private readonly stations: StationsService,
  ) {}

  @Get()
  @RequirePermission('compare:read')
  async compareVersions(@Param('id') id: string, @CurrentUser() user: AuthUser, @Query('v1') v1?: string, @Query('v2') v2?: string, @Query('task_id') taskId?: string, @Query('source') source?: string) {
    await this.stations.assertReadableInTask(id, user, taskId);
    return this.compare.compareVersions(id, { v1, v2, task_id: taskId, source });
  }

  @Get('report')
  @RequirePermission('compare:export')
  async report(@Param('id') id: string, @CurrentUser() user: AuthUser, @Query('v1') v1?: string, @Query('v2') v2?: string, @Query('task_id') taskId?: string, @Query('source') source?: string) {
    await this.stations.assertReadableInTask(id, user, taskId);
    return this.compare.buildCompareReport(id, { v1, v2, task_id: taskId, source });
  }

  @Get('line-options')
  @RequirePermission('compare:read')
  async lineOptions(@Param('id') id: string, @CurrentUser() user: AuthUser, @Query('task_id') taskId?: string) {
    if (!taskId) throw new BadRequestException('产线场景比较必须指定 task_id');
    await this.stations.assertReadableInTask(id, user, taskId);
    return this.compare.lineScenarioOptions(id, taskId, user);
  }

  @Post('line-scenario')
  @RequirePermission('compare:read')
  async lineScenario(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Query('task_id') taskId: string | undefined,
    @Body() input: LineScenarioRequestDto,
  ) {
    if (!taskId) throw new BadRequestException('产线场景比较必须指定 task_id');
    await this.stations.assertReadableInTask(id, user, taskId);
    return this.compare.buildLineScenario(id, taskId, input, user);
  }
}
