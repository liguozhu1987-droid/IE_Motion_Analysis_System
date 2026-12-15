import { BadRequestException, Body, Controller, Get, Post, Req } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { RulesService } from '../../core/rules/rules.service';
import { RequirePermission } from '../../rbac/require-permission.decorator';
import { AuthedRequest } from '../../auth/auth-user.interface';

/**
 * 收益参数（benefit_params 规则集在线读写，写入走规则发布=可回滚）。
 * 年化收益 = 瓶颈 CT 节省秒数 × 年度 Volume ÷ 3600 × 工厂费率(元/h)。
 */
@Controller('config')
export class SettingsController {
  constructor(
    private readonly rules: RulesService,
    @InjectDataSource() private readonly ds: DataSource,
  ) {}

  @Get('benefit-params')
  @RequirePermission('settings:benefit-read')
  getParams() {
    const entry = this.rules.getActive('benefit_params');
    return {
      version: entry.version,
      source: entry.source,
      formula: '年节省工时 = 瓶颈 CT 节省秒数 × 年度 Volume ÷ 3600；年化收益 = 年节省工时 × 工厂小时费率',
      factories: Array.isArray(entry.json?.factories) ? entry.json.factories : [],
    };
  }

  @Get('benefit-params/factories')
  @RequirePermission('settings:benefit-read')
  async getBenefitFactories() {
    const rows = await this.ds.query(
      `SELECT f.id AS factory_id, f.code AS factory_code, f.name AS factory_name
       FROM CMC.dbo.factories f
       WHERE f.is_active = 1
       ORDER BY f.code`,
    ) as Array<{ factory_id: number | string; factory_code: string; factory_name: string }>;
    return rows.map((row) => ({
      factory_id: Number(row.factory_id),
      factory_code: row.factory_code,
      factory_name: row.factory_name,
    }));
  }

  @Post('benefit-params')
  @RequirePermission('settings:benefit-write')
  async putParams(@Body() body: { factories: any[] }, @Req() req: AuthedRequest) {
    if (!Array.isArray(body?.factories)) throw new BadRequestException('工厂小时费率必须是数组');
    const seen = new Set<string>();
    for (const factory of body.factories) {
      const code = String(factory?.factory_code ?? '').trim().toUpperCase();
      const rate = factory?.rate_yuan_per_hour;
      if (!code) throw new BadRequestException('工厂编码不能为空');
      if (seen.has(code)) throw new BadRequestException(`工厂 ${code} 重复`);
      seen.add(code);
      if (rate !== null && rate !== undefined
        && (!Number.isFinite(Number(rate)) || Number(rate) <= 0)) {
        throw new BadRequestException(`工厂 ${code} 小时费率必须大于 0，或留空表示未配置`);
      }
    }
    const entry = this.rules.getActive('benefit_params');
    const content = { ...entry.json };
    delete content.lines;
    delete content.by_line;
    content.note = '仅配置工厂小时费率；年节省工时按任务年度 Volume 与瓶颈 CT 节省计算，年化收益再乘工厂小时费率。';
    content.factories = body.factories;
    // v3.19：publish 内部做版本号治理（同 code 撞车自动顺延），不再产同名 RV1.0 历史
    const r = await this.rules.publish('benefit_params', content, req.user!.username);
    return {
      rule_set_id: r.rule_set_id,
      version: r.version,
      factories: body.factories,
    };
  }
}
