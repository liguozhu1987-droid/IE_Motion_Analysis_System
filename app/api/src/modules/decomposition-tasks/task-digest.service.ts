import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { APP_CONFIG, AppConfig } from '../../core/config/configuration';
import { AlertMailerService } from '../../core/alert/mailer.service';
import { AuthUser, DataScope } from '../../auth/auth-user.interface';
import { Role, UserRole } from '../../entities/rbac.entity';
import { User } from '../../entities/user.entity';
import { TasksService } from './tasks.service';

@Injectable()
export class TaskDigestService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(TaskDigestService.name);
  private timer: NodeJS.Timeout | null = null;
  private warnedConfigDate = '';
  private running = false;

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly tasks: TasksService,
    private readonly mailer: AlertMailerService,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
  ) {}

  onModuleInit() {
    if (this.cfg.nodeEnv !== 'production') return;
    this.timer = setInterval(() => { void this.runIfDue(); }, 60_000);
    this.timer.unref();
    void this.runIfDue();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async getPreference(user: AuthUser) {
    const row = await this.ds.getRepository(User).findOne({
      where: { user_id: user.userId, tenant_id: user.tenantId, status: 'active' },
    } as any);
    if (!row) throw new NotFoundException('用户不存在或已停用');
    return {
      enabled: Number(row.task_digest_enabled) === 1,
      email_configured: Boolean(row.email?.trim()),
      delivery_ready: this.mailer.smtpReady && Boolean(this.cfg.webBaseUrl),
    };
  }

  async setPreference(enabled: boolean, user: AuthUser) {
    const repo = this.ds.getRepository(User);
    const row = await repo.findOne({
      where: { user_id: user.userId, tenant_id: user.tenantId, status: 'active' },
    } as any);
    if (!row) throw new NotFoundException('用户不存在或已停用');
    if (enabled && !row.email?.trim()) {
      throw new BadRequestException('账号尚未登记邮箱，请联系管理员补充后再订阅');
    }
    await repo.update(
      { user_id: user.userId, tenant_id: user.tenantId },
      { task_digest_enabled: enabled ? 1 : 0 },
    );
    return {
      enabled,
      email_configured: Boolean(row.email?.trim()),
      delivery_ready: this.mailer.smtpReady && Boolean(this.cfg.webBaseUrl),
    };
  }

  private shanghaiParts(date: Date) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
      hour: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return {
      date: `${values.year}-${values.month}-${values.day}`,
      weekday: values.weekday,
      hour: values.hour,
    };
  }

  private async authUser(user: User): Promise<AuthUser> {
    const roleRows = await this.ds.getRepository(UserRole).createQueryBuilder('ur')
      .innerJoin(Role, 'role', 'role.role_id = ur.role_id')
      .select('role.code', 'role_code')
      .where('ur.user_id = :userId', { userId: user.user_id })
      .getRawMany<{ role_code: string }>();
    const dataScope: DataScope = ['own', 'line', 'tenant', 'all'].includes(user.data_scope)
      ? user.data_scope as DataScope
      : 'own';
    return {
      userId: user.user_id,
      username: user.username,
      displayName: user.display_name,
      tenantId: user.tenant_id,
      roles: roleRows.map((row) => row.role_code),
      permissions: new Set<string>(),
      mustChangePwd: Number(user.must_change_pwd) === 1,
      dataScope,
      employeeNo: user.employee_no,
      authSource: user.auth_source === 'oidc' ? 'oidc' : 'local',
    };
  }

  private async collectDueTodos(user: AuthUser) {
    const collected = new Map<string, { taskNo: string; label: string; dueDate: string }>();
    for (const scope of ['owned', 'participating'] as const) {
      let page = 1;
      let total = 0;
      do {
        const result = await this.tasks.list({ scope, page, limit: 100 }, user);
        total = result.total;
        for (const task of result.items) {
          for (const todo of task.todo_items ?? []) {
            if (!todo.due_date) continue;
            collected.set(`${task.task_id}:${todo.kind}`, {
              taskNo: task.task_no,
              label: todo.label,
              dueDate: todo.due_date,
            });
          }
        }
        page += 1;
      } while ((page - 1) * 100 < total);
    }
    return [...collected.values()].sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  }

  private async sendUserDigest(user: User, weekStart: Date, loginUrl: string) {
    const claim = await this.ds.getRepository(User).createQueryBuilder()
      .update(User)
      .set({ task_digest_last_attempt_at: new Date() })
      .where('user_id = :userId AND tenant_id = :tenantId', {
        userId: user.user_id,
        tenantId: user.tenant_id,
      })
      .andWhere('task_digest_enabled = :enabled', { enabled: 1 })
      .andWhere('(task_digest_last_attempt_at IS NULL OR task_digest_last_attempt_at < :weekStart)', { weekStart })
      .execute();
    if (Number(claim.affected ?? 0) !== 1) return;

    const dueTodos = await this.collectDueTodos(await this.authUser(user));
    const lines = [
      '您好，以下是本周有明确截止日期的任务待办摘要。',
      '邮件仅包含任务编号、待办类型和截止日期，不包含工位或改善 Case 明细。',
      '',
    ];
    if (dueTodos.length === 0) {
      lines.push('本周暂无带明确截止日期的任务待办。');
    } else {
      for (const todo of dueTodos) {
        lines.push(`任务编号：${todo.taskNo}；待办类型：${todo.label}；截止日期：${todo.dueDate}`);
      }
    }
    lines.push('', `登录后查看我的工作台：${loginUrl}`);
    const sent = await this.mailer.sendTo(
      user.email ?? '',
      '我的工作台每周待办摘要',
      lines.join('\n'),
    );
    if (!sent) {
      this.log.warn(`用户周报发送未完成（user_id=${user.user_id}）；本周不自动重复发送`);
      return;
    }
    await this.ds.getRepository(User).update(
      { user_id: user.user_id, tenant_id: user.tenant_id },
      { task_digest_last_sent_at: new Date() },
    );
  }

  private async runIfDue() {
    if (this.running || this.cfg.nodeEnv !== 'production') return;
    const parts = this.shanghaiParts(new Date());
    if (parts.weekday !== 'Mon' || parts.hour !== '09') return;
    if (!this.mailer.smtpReady || !this.cfg.webBaseUrl) {
      if (this.warnedConfigDate !== parts.date) {
        this.warnedConfigDate = parts.date;
        this.log.warn('本周工作台摘要未发送：需配置 SMTP_HOST 与 WEB_BASE_URL');
      }
      return;
    }
    this.running = true;
    try {
      const weekStart = new Date(`${parts.date}T00:00:00+08:00`);
      const loginUrl = `${this.cfg.webBaseUrl}/#/my-workbench`;
      const users = await this.ds.getRepository(User).find({
        where: { task_digest_enabled: 1, status: 'active' },
      } as any);
      for (const user of users) {
        if (!user.email?.trim()) {
          this.log.warn(`已订阅用户未登记邮箱（user_id=${user.user_id}）；跳过工作台摘要`);
          continue;
        }
        try {
          await this.sendUserDigest(user, weekStart, loginUrl);
        } catch (error) {
          this.log.error(`用户周报生成失败（user_id=${user.user_id}）: ${(error as Error).message}`);
        }
      }
    } catch (error) {
      this.log.error(`工作台周报调度失败: ${(error as Error).message}`);
    } finally {
      this.running = false;
    }
  }
}
