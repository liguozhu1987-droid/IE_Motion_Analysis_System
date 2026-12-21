import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { RequirePermission } from '../../rbac/require-permission.decorator';
import { CurrentUser } from '../../rbac/current-user.decorator';
import { AuthUser } from '../../auth/auth-user.interface';
import {
  AiProposalRequestDto, CreateLineBalancePlanDto, PlanDiffQueryDto, PlanItemRemovalHistoryQueryDto,
  RejectLineBalancePlanDto, SaveLineBalancePlanDto,
} from './line-balance-planning.dto';
import { LineBalancePlanningService } from './line-balance-planning.service';

@Controller('tasks/:taskId/line-balance-plans')
export class LineBalancePlanningController {
  constructor(private readonly plans: LineBalancePlanningService) {}

  @Get()
  @RequirePermission('element:read')
  list(@Param('taskId') taskId: string, @CurrentUser() user: AuthUser) {
    return this.plans.list(taskId, user);
  }

  @Post()
  @RequirePermission('element:write')
  create(
    @Param('taskId') taskId: string,
    @Body() body: CreateLineBalancePlanDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.plans.create(taskId, body, user);
  }

  @Get(':planId')
  @RequirePermission('element:read')
  detail(
    @Param('taskId') taskId: string,
    @Param('planId') planId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.plans.detail(taskId, planId, user);
  }

  @Get(':planId/item-removals')
  @RequirePermission('element:read')
  itemRemovalHistory(
    @Param('taskId') taskId: string,
    @Param('planId') planId: string,
    @Query() query: PlanItemRemovalHistoryQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.plans.itemRemovalHistory(taskId, planId, query.q, query.page ?? 1, user);
  }

  @Get(':planId/diff')
  @RequirePermission('element:read')
  diff(
    @Param('taskId') taskId: string,
    @Param('planId') planId: string,
    @Query() query: PlanDiffQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.plans.diff(taskId, planId, query.baseline, user);
  }

  @Post(':planId/ai-proposals')
  @RequirePermission('element:write')
  handleAiProposal(
    @Param('taskId') taskId: string,
    @Param('planId') planId: string,
    @Body() body: AiProposalRequestDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.plans.handleAiProposal(taskId, planId, body, user);
  }

  @Delete(':planId')
  @RequirePermission('element:write')
  deleteDraft(
    @Param('taskId') taskId: string,
    @Param('planId') planId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.plans.deleteDraft(taskId, planId, user);
  }

  @Post(':planId/preview')
  @RequirePermission('element:write')
  preview(
    @Param('taskId') taskId: string,
    @Param('planId') planId: string,
    @Body() body: SaveLineBalancePlanDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.plans.preview(taskId, planId, body, user);
  }

  @Patch(':planId')
  @RequirePermission('element:write')
  save(
    @Param('taskId') taskId: string,
    @Param('planId') planId: string,
    @Body() body: SaveLineBalancePlanDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.plans.save(taskId, planId, body, user);
  }

  @Post(':planId/clone')
  @RequirePermission('element:write')
  clone(
    @Param('taskId') taskId: string,
    @Param('planId') planId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.plans.clone(taskId, planId, user);
  }

  @Post(':planId/submit')
  @RequirePermission('element:write')
  submit(
    @Param('taskId') taskId: string,
    @Param('planId') planId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.plans.submit(taskId, planId, user);
  }

  @Post(':planId/publish')
  @RequirePermission('element:read')
  publish(
    @Param('taskId') taskId: string,
    @Param('planId') planId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.plans.publish(taskId, planId, user);
  }

  @Post(':planId/reject')
  @RequirePermission('element:read')
  reject(
    @Param('taskId') taskId: string,
    @Param('planId') planId: string,
    @Body() body: RejectLineBalancePlanDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.plans.reject(taskId, planId, body, user);
  }
}
