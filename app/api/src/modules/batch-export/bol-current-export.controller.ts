import { Controller, Get, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import { RequirePermission } from '../../rbac/require-permission.decorator';
import { CurrentUser } from '../../rbac/current-user.decorator';
import { AuthUser } from '../../auth/auth-user.interface';
import { BolCurrentExportService } from './bol-current-export.service';

@Controller('export')
export class BolCurrentExportController {
  constructor(private readonly service: BolCurrentExportService) {}

  @Get('bol-current.xlsx')
  @RequirePermission('suggestion:generate')
  async export(
    @Query('task_id') taskId: string,
    @Query('stations') stations: string | undefined,
    @CurrentUser() user: AuthUser,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const result = await this.service.export(taskId, stations, user);
    const safeTask = result.taskNo.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48);
    const stamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
    const asciiName = `BOL_Summary_${safeTask}_${stamp}.xlsx`;
    const downloadName = `BOL汇总表_${safeTask}_${stamp}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition',
      `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(downloadName)}`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Length', String(result.buffer.length));
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Export-Stats');
    res.setHeader('X-Export-Stats', JSON.stringify({
      stations: result.stationCount,
      actions: result.actionCount,
      projectInfoFound: result.projectInfoFound,
    }));
    return new StreamableFile(result.buffer);
  }
}
