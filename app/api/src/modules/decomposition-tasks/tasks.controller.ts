import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { RequirePermission } from '../../rbac/require-permission.decorator';
import { CurrentUser } from '../../rbac/current-user.decorator';
import { AuthUser } from '../../auth/auth-user.interface';
import { TasksService } from './tasks.service';
import { AddStationsDto, AddTaskMemberDto, CloneElementsDto, CreateTaskDto, ListTasksDto, SelectAnalysisVersionDto, TaskMemberCandidatesDto, TaskMemberRoleDto, TransferTaskOwnerDto, UpdateTaskStationOperationModeDto, WithdrawStationDto } from './tasks.dto';

/**
 * 分解任务端点（Phase 2 / 定稿 §3.8）。
 *
 * 权限：读 element:read（与批量导出一致）/ 写 element:write；
 *       任务级 tenant 隔离由 TasksService.assertTaskReadable 收口，工位级仍逐工位走 ACL。
 * 产线在这里只是任务下拉的**筛选器**，不再是独立导出范围（方案 §3.8）。
 */
@Controller('tasks')
export class TasksController {
  constructor(private readonly tasks: TasksService) {}

  @Get()
  @RequirePermission('element:read')
  async list(@Query() q: ListTasksDto, @CurrentUser() user: AuthUser) {
    return this.tasks.list(q, user);
  }

  @Get('workbench')
  @RequirePermission('element:read')
  async workbench(@Query() q: ListTasksDto, @CurrentUser() user: AuthUser) {
    return this.tasks.workbench(q, user);
  }

  @Get('station-candidates')
  @RequirePermission('element:write')
  async stationCandidates(
    @Query('line_id') lineId: string,
    @Query('task_id') taskId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.tasks.stationCandidates(lineId, user, taskId);
  }

  @Get(':id')
  @RequirePermission('element:read')
  async detail(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.tasks.detail(id, user);
  }

  @Get(':id/members')
  @RequirePermission('element:read')
  async members(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.tasks.listMembers(id, user);
  }

  @Get(':id/members/candidates')
  @RequirePermission('element:write')
  async memberCandidates(
    @Param('id') id: string,
    @Query() q: TaskMemberCandidatesDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.tasks.memberCandidates(id, q, user);
  }

  @Post()
  @RequirePermission('element:write')
  async create(@Body() body: CreateTaskDto, @CurrentUser() user: AuthUser) {
    return this.tasks.create(body, user);
  }

  @Post(':id/stations')
  @RequirePermission('element:write')
  async addStations(@Param('id') id: string, @Body() body: AddStationsDto, @CurrentUser() user: AuthUser) {
    return this.tasks.addStations(id, body, user);
  }

  @Post(':id/members')
  @RequirePermission('element:write')
  async addMember(@Param('id') id: string, @Body() body: AddTaskMemberDto, @CurrentUser() user: AuthUser) {
    return this.tasks.addMember(id, body, user);
  }

  @Delete(':id/members/:userId')
  @RequirePermission('element:write')
  async removeMember(@Param('id') id: string, @Param('userId') userId: string, @CurrentUser() user: AuthUser) {
    return this.tasks.removeMember(id, userId, user);
  }

  @Patch(':id/members/:userId')
  @RequirePermission('element:write')
  async updateMemberRole(
    @Param('id') id: string,
    @Param('userId') userId: string,
    @Body() body: TaskMemberRoleDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.tasks.updateMemberRole(id, userId, body, user);
  }

  @Patch(':id/owner')
  @RequirePermission('element:write')
  async transferOwner(@Param('id') id: string, @Body() body: TransferTaskOwnerDto, @CurrentUser() user: AuthUser) {
    return this.tasks.transferOwner(id, body, user);
  }

  @Post(':id/start')
  @RequirePermission('element:write')
  async start(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.tasks.start(id, user);
  }

  @Post(':id/complete')
  @RequirePermission('element:write')
  async complete(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.tasks.complete(id, user);
  }

  @Post(':id/archive')
  @RequirePermission('element:write')
  async archive(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.tasks.archive(id, user);
  }

  @Delete(':id')
  @RequirePermission('element:write')
  async deleteTask(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.tasks.deleteTask(id, user);
  }

  @Delete(':id/stations/:stationId')
  @RequirePermission('element:write')
  async removeStation(@Param('id') id: string, @Param('stationId') stationId: string, @CurrentUser() user: AuthUser) {
    return this.tasks.removeStation(id, stationId, user);
  }

  @Post(':id/stations/:stationId/withdraw')
  @RequirePermission('element:write')
  async withdrawStation(
    @Param('id') id: string,
    @Param('stationId') stationId: string,
    @Body() body: WithdrawStationDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.tasks.withdrawStation(id, stationId, body, user);
  }

  /** 从基线任务复制要素快照；新任务导出的要素集合与源任务互不串 */
  @Post(':id/clone-elements')
  @RequirePermission('element:write')
  async cloneElements(@Param('id') id: string, @Body() body: CloneElementsDto, @CurrentUser() user: AuthUser) {
    return this.tasks.cloneElements(id, body, user);
  }

  /** 选择任务工位的唯一分析依据版本；AI 值须由人工确认。 */
  @Post(':id/stations/:stationId/analysis-version')
  @RequirePermission('element:write')
  async selectAnalysisVersion(
    @Param('id') id: string,
    @Param('stationId') stationId: string,
    @Body() body: SelectAnalysisVersionDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.tasks.selectAnalysisVersion(id, stationId, body, user);
  }

  @Patch(':id/stations/:stationId/operation-mode')
  @RequirePermission('element:write')
  async updateStationOperationMode(
    @Param('id') id: string,
    @Param('stationId') stationId: string,
    @Body() body: UpdateTaskStationOperationModeDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.tasks.updateStationOperationMode(id, stationId, body, user);
  }
}
