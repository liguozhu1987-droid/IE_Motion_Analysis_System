import { BadRequestException, Body, Controller, Get, Headers, Param, Patch, Post, Query } from '@nestjs/common';
import { RequirePermission } from '../../rbac/require-permission.decorator';
import { CurrentUser } from '../../rbac/current-user.decorator';
import { AuthUser } from '../../auth/auth-user.interface';
import { CreateSystemFeedbackDto, UpdateSystemFeedbackDto } from './dto';
import { AgentExportFormat } from './agent-export';
import { SystemFeedbackService } from './system-feedback.service';

@Controller('system-feedback')
export class SystemFeedbackController {
  constructor(private readonly feedback: SystemFeedbackService) {}

  private parseLimit(raw?: string): number | undefined {
    if (raw === undefined) return undefined;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 1 || value > 200) {
      throw new BadRequestException('limit 必须是 1 到 200 之间的整数');
    }
    return value;
  }

  @Post()
  @RequirePermission('auth:self')
  create(
    @Body() dto: CreateSystemFeedbackDto,
    @CurrentUser() user: AuthUser,
    @Headers('user-agent') userAgent?: string,
  ) {
    return this.feedback.create(dto, user, userAgent);
  }

  @Get('mine')
  @RequirePermission('auth:self')
  mine(@CurrentUser() user: AuthUser) {
    return this.feedback.listMine(user);
  }

  @Get('admin')
  @RequirePermission('user:read')
  listAdmin(
    @CurrentUser() user: AuthUser,
    @Query('status') status?: string,
    @Query('category') category?: string,
    @Query('limit') limit?: string,
  ) {
    return this.feedback.listAdmin(user, {
      status,
      category,
      limit: this.parseLimit(limit),
    });
  }

  @Get(':id/agent-export')
  @RequirePermission('auth:self')
  async exportForAgent(
    @Param('id') feedbackId: string,
    @CurrentUser() user: AuthUser,
    @Query('format') format?: string,
  ) {
    if (format !== undefined && format !== 'json' && format !== 'markdown') {
      throw new BadRequestException('format 只支持 markdown 或 json');
    }
    const selectedFormat: AgentExportFormat = format === 'json' ? 'json' : 'markdown';
    return this.feedback.exportForAgent(feedbackId, user, selectedFormat);
  }

  @Get(':id')
  @RequirePermission('auth:self')
  get(@Param('id') feedbackId: string, @CurrentUser() user: AuthUser) {
    return this.feedback.getVisible(feedbackId, user);
  }

  @Patch(':id/triage')
  @RequirePermission('user:write')
  updateTriage(
    @Param('id') feedbackId: string,
    @Body() dto: UpdateSystemFeedbackDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.feedback.updateTriage(feedbackId, dto, user);
  }
}
