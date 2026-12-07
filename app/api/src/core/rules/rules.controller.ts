import { Controller, Get, Post, Body, Param, NotFoundException, ForbiddenException } from '@nestjs/common';
import { RulesService } from './rules.service';
import { RequirePermission } from '../../rbac/require-permission.decorator';
import { CurrentUser } from '../../rbac/current-user.decorator';
import { AuthUser } from '../../auth/auth-user.interface';
import { hasFullAccess } from '../../rbac/full-access';

/** 规则管理：查看/发布/列表。GET 需 rule:read；发布需 rule:write（安全默认：不标注=拒绝）。 */
@Controller('rules')
export class RulesController {
  constructor(private readonly rules: RulesService) {}

  @Get()
  @RequirePermission('rule:read')
  async snapshot() {
    await this.rules.refreshFromDb();
    return this.rules.snapshot();
  }

  @Get('sets')
  @RequirePermission('rule:read')
  async listSets() {
    return this.rules.listAll();
  }

  @Get('sets/:ruleSetId')
  @RequirePermission('rule:read')
  versionContent(@Param('ruleSetId') ruleSetId: string) {
    return this.rules.versionContent(ruleSetId);
  }

  @Post('sets/:ruleSetId/rollback')
  @RequirePermission('rule:write')
  async rollback(
    @Param('ruleSetId') ruleSetId: string,
    @Body() body: { operator?: string },
    @CurrentUser() user: AuthUser,
  ) {
    const previous = await this.rules.versionContent(ruleSetId);
    if (previous.code === 'cycle_sample_policy' && !hasFullAccess(user.roles)) {
      throw new ForbiddenException('循环样本规则仅系统管理员可回滚');
    }
    return this.rules.rollback(ruleSetId, body.operator ?? 'unknown');
  }

  /**
   * 读取某组生效规则的完整内容（规则管理页的编辑基础）。
   * 声明在 'sets' 之后：Nest 按声明顺序匹配，字面量路由优先于参数路由。
   */
  @Get(':code')
  @RequirePermission('rule:read')
  async content(@Param('code') code: string) {
    await this.rules.refreshFromDb();
    try {
      const entry = this.rules.getActive(code);
      return { code, version: entry.version, source: entry.source, content: entry.json };
    } catch {
      throw new NotFoundException(`规则集 ${code} 不存在（DB 与文件均无）`);
    }
  }

  @Post(':code/publish')
  @RequirePermission('rule:write')
  async publish(
    @Param('code') code: string,
    @Body() body: { content: any; operator?: string },
    @CurrentUser() user: AuthUser,
  ) {
    if (code === 'cycle_sample_policy' && !hasFullAccess(user.roles)) {
      throw new ForbiddenException('循环样本规则仅系统管理员可发布');
    }
    const r = await this.rules.publish(code, body.content, body.operator ?? 'unknown');
    // version=实际发布版本（撞车时已自动顺延）；bumped=true 表示调用方填的版本号已发布过
    return { rule_set_id: r.rule_set_id, code, version: r.version, bumped: r.bumped };
  }
}
