import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { AuthUser } from '../../auth/auth-user.interface';
import { CreateSystemFeedbackDto, FEEDBACK_CATEGORIES, FEEDBACK_STATUSES, UpdateSystemFeedbackDto } from './dto';
import { AgentExportFormat, buildAgentFeedbackExport, sanitizeFeedbackText } from './agent-export';
import { SystemFeedback } from './system-feedback.entity';

@Injectable()
export class SystemFeedbackService {
  constructor(private readonly dataSource: DataSource) {}

  async create(dto: CreateSystemFeedbackDto, user: AuthUser, browserInfo?: string): Promise<SystemFeedback> {
    const repository = this.dataSource.getRepository(SystemFeedback);
    const feedback = repository.create({
      feedback_id: randomUUID(),
      tenant_id: user.tenantId,
      created_by_user_id: user.userId,
      created_by_username: user.username,
      created_by_display_name: user.displayName,
      category: dto.category,
      area: dto.area,
      status: 'new',
      priority: 'normal',
      impact: dto.impact,
      frequency: dto.frequency,
      title: sanitizeFeedbackText(dto.title)?.trim() ?? '',
      description: sanitizeFeedbackText(dto.description)?.trim() ?? '',
      reproduction_steps: sanitizeFeedbackText(dto.reproduction_steps)?.trim() || null,
      expected_behavior: sanitizeFeedbackText(dto.expected_behavior)?.trim() || null,
      actual_behavior: sanitizeFeedbackText(dto.actual_behavior)?.trim() || null,
      route_key: dto.route_key,
      browser_info: sanitizeFeedbackText(browserInfo?.slice(0, 512)) ?? null,
    });
    return repository.save(feedback);
  }

  async listMine(user: AuthUser): Promise<SystemFeedback[]> {
    return this.dataSource.getRepository(SystemFeedback).find({
      where: { tenant_id: user.tenantId, created_by_user_id: user.userId },
      order: { created_at: 'DESC' },
      take: 100,
    });
  }

  async listAdmin(
    user: AuthUser,
    filters: { status?: string; category?: string; limit?: number },
  ): Promise<{ items: SystemFeedback[]; total: number }> {
    if (!user.permissions.has('user:read')) throw new ForbiddenException('无权管理问题反馈');
    if (filters.status && !FEEDBACK_STATUSES.includes(filters.status as typeof FEEDBACK_STATUSES[number])) {
      throw new BadRequestException('无效的反馈状态');
    }
    if (filters.category && !FEEDBACK_CATEGORIES.includes(filters.category as typeof FEEDBACK_CATEGORIES[number])) {
      throw new BadRequestException('无效的反馈类型');
    }
    const limit = Number.isInteger(filters.limit) ? Math.min(Math.max(filters.limit!, 1), 200) : 100;
    const query = this.dataSource.getRepository(SystemFeedback).createQueryBuilder('feedback')
      .where('feedback.tenant_id = :tenantId', { tenantId: user.tenantId });
    if (filters.status) query.andWhere('feedback.status = :status', { status: filters.status });
    if (filters.category) query.andWhere('feedback.category = :category', { category: filters.category });
    const [items, total] = await query
      .orderBy('feedback.created_at', 'DESC')
      .take(limit)
      .getManyAndCount();
    return { items, total };
  }

  async getVisible(feedbackId: string, user: AuthUser): Promise<SystemFeedback> {
    const row = await this.dataSource.getRepository(SystemFeedback).findOne({
      where: { feedback_id: feedbackId, tenant_id: user.tenantId },
    });
    if (!row) throw new NotFoundException('问题反馈不存在');
    if (row.created_by_user_id !== user.userId && !user.permissions.has('user:read')) {
      throw new ForbiddenException('无权查看此问题反馈');
    }
    return row;
  }

  async updateTriage(
    feedbackId: string,
    dto: UpdateSystemFeedbackDto,
    user: AuthUser,
  ): Promise<SystemFeedback> {
    if (!user.permissions.has('user:write')) throw new ForbiddenException('无权更新问题反馈分诊');
    const row = await this.getVisible(feedbackId, user);
    if (!Object.values(dto).some((value) => value !== undefined)) {
      throw new BadRequestException('至少提供一个分诊字段');
    }
    if (dto.status !== undefined) row.status = dto.status;
    if (dto.priority !== undefined) row.priority = dto.priority;
    if (dto.assigned_to !== undefined) row.assigned_to = dto.assigned_to?.trim() || null;
    if (dto.triage_notes !== undefined) row.triage_notes = sanitizeFeedbackText(dto.triage_notes)?.trim() || null;
    if (dto.root_cause !== undefined) row.root_cause = sanitizeFeedbackText(dto.root_cause)?.trim() || null;
    if (dto.resolution !== undefined) row.resolution = sanitizeFeedbackText(dto.resolution)?.trim() || null;
    if (dto.verification !== undefined) row.verification = sanitizeFeedbackText(dto.verification)?.trim() || null;
    if (dto.fix_version !== undefined) row.fix_version = dto.fix_version?.trim() || null;
    return this.dataSource.getRepository(SystemFeedback).save(row);
  }

  async exportForAgent(
    feedbackId: string,
    user: AuthUser,
    format: AgentExportFormat,
  ): Promise<ReturnType<typeof buildAgentFeedbackExport>> {
    const row = await this.getVisible(feedbackId, user);
    return buildAgentFeedbackExport(row, format);
  }
}
