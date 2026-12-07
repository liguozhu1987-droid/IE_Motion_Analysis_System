import { Controller, Get, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import { RequirePermission } from '../../rbac/require-permission.decorator';
import { CurrentUser } from '../../rbac/current-user.decorator';
import { AuthUser } from '../../auth/auth-user.interface';
import { VaAnalysisExportService } from './va-analysis-export.service';

@Controller('export')
export class VaAnalysisExportController {
  constructor(private readonly service: VaAnalysisExportService) {}

  @Get('va-analysis.xlsx')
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
    const asciiName = `Company_VA_Template_${safeTask}_${stamp}.xlsx`;
    const downloadName = `公司标准VA分析表_${safeTask}_${stamp}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition',
      `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(downloadName)}`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Length', String(result.buffer.length));
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Export-Stats');
    res.setHeader('X-Export-Stats', JSON.stringify({
      stations: result.stationCount,
      actions: result.actionCount,
      measures: result.measureCount,
      unlinkedMeasures: result.unlinkedMeasureCount,
    }));
    return new StreamableFile(result.buffer);
  }
}
