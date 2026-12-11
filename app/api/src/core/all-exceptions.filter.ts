import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';

/** 无显式 error 字段时按状态码给业务化标题，避免 409/400 被显示成「服务器内部错误」 */
const STATUS_TITLE: Record<number, string> = {
  400: '请求参数非法',
  401: '未认证',
  403: '无权限访问',
  404: '资源不存在',
  409: '数据冲突',
  422: '业务校验未通过',
  429: '请求过于频繁',
};

function missingLineBalancePlanTable(exception: unknown): string | null {
  if (!(exception instanceof Error)) return null;
  const databaseError = exception as Error & { driverError?: { message?: unknown } };
  const messages = [databaseError.message, databaseError.driverError?.message]
    .filter((message): message is string => typeof message === 'string');
  for (const message of messages) {
    const match = /Invalid object name ['"]((?:dbo\.)?t_line_balance_plan(?:_op|_item|_dependency)?)['"]/i.exec(message);
    if (match) return match[1];
  }
  return null;
}

/** 全局异常过滤器：统一错误体 { title, status, detail, request_id }（与 MVP 口径一致） */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly log = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest();
    const res = ctx.getResponse();
    const requestId = (req.headers?.['x-request-id'] as string) || randomUUID().slice(0, 8);

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let title = '服务器内部错误';
    let detail = '';
    let planningSchemaUnavailable = false;
    const payload: Record<string, unknown> = {};

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'string') detail = body;
      else if (body && typeof body === 'object') {
        const b = body as any;
        detail = Array.isArray(b.message) ? b.message.join('; ') : b.message ?? b.error ?? '';
        title = STATUS_TITLE[status] ?? b.error ?? title;
        // 业务校验错误清单（V1/V2/V3/IMPORT 编码）随统一信封透传，前端逐条定位
        if (Array.isArray(b.errors)) payload.errors = b.errors;
        if (Array.isArray(b.warnings)) payload.warnings = b.warnings;
        // 业务附加字段：错误码 / 红线待确认清单 / 合法迁移表 / 操作提示
        if (typeof b.code === 'string') payload.code = b.code;
        if (Array.isArray(b.requires)) payload.requires = b.requires;
        if (b.allowed !== undefined) payload.allowed = b.allowed;
        // Phase 3 / D1：多生效任务 409 的候选任务清单，供前端直接渲染任务选择器
        if (Array.isArray(b.candidates)) payload.candidates = b.candidates;
        if (typeof b.hint === 'string') payload.hint = b.hint;
      }
    } else if (exception instanceof Error) {
      const missingTable = missingLineBalancePlanTable(exception);
      if (missingTable) {
        status = HttpStatus.SERVICE_UNAVAILABLE;
        title = '产线平衡规划暂不可用';
        detail = `当前 API 连接的数据库缺少规划表 ${missingTable}。请确认数据库目标，并按项目迁移流程升级数据库后重试。`;
        planningSchemaUnavailable = true;
      } else {
        detail = exception.message;
        this.log.error(`[${requestId}] ${exception.stack}`);
      }
    }

    if (status >= 500) {
      if (planningSchemaUnavailable) this.log.warn(`[${requestId}] 产线平衡规划表未部署`);
      else this.log.error(`[${requestId}] ${(exception as Error)?.message}`);
    }
    res.status(status).json({ title, status, detail, ...payload, request_id: requestId });
  }
}
