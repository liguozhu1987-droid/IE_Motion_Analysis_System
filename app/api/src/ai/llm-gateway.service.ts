import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { APP_CONFIG } from '../core/config/configuration';
import { AppConfig } from '../core/config/configuration';
import { Inject } from '@nestjs/common';
import { AiUsageService } from './ai-usage.service';

export interface LlmMessage { role: 'system' | 'user'; content: string; }

export interface LlmEndpointOverride {
  baseUrl: string; apiKey: string; model: string;
}

export interface LlmUsageContext {
  feature: 'waste_analysis' | 'improvement_suggestion';
  tenantId: string;
  userId: string;
  stationId: string;
  lineId: string;
  batchId: string;
  /** 业务层 JSON 解析重试序号，从 1 开始 */
  attemptNo?: number;
}

export interface LlmChatOptions {
  maxTokens?: number;
  temperature?: number;
  responseFormat?: {
    type: 'json_schema';
    json_schema: {
      name: string;
      strict: true;
      schema: Record<string, unknown>;
    };
  };
  /** 单次请求超时覆盖；默认仍使用全局 AI_TIMEOUT_MS。 */
  timeoutMs?: number;
  /** 端点覆盖（ai-suggest 模块用 AI_LLM_* 独立端点；缺省用全局 AI_* 配置） */
  endpoint?: LlmEndpointOverride;
  /** 绕过全局 AI_ENABLED 开关（ai-suggest 有独立开关 AI_SUGGEST_ENABLED） */
  ignoreGlobalSwitch?: boolean;
  /**
   * 推理模型适配（v3.36）：火山方舟等推理模型先在 reasoning_content 思维链、再在 content 出答案；
   * max_tokens 被推理耗尽时 content 恒空（finish_reason=length）。true 时请求带 thinking:{type:'disabled'}
   * 关闭思维链（不支持的网关报 400 → 自动去掉该参数重试一次）。
   */
  disableThinking?: boolean;
  /** 仅正式业务生成传入；连接测试、自测及其他调用缺省不写正式用量。 */
  usage?: LlmUsageContext;
}

export interface LlmChatResponse {
  text: string;
  tokensUsed: number;
  finishReason: string | null;
  responseFormatApplied: boolean;
}

export class LlmOutputTruncatedError extends Error {
  constructor(
    readonly maxTokens: number,
    readonly tokensUsed: number,
  ) {
    super(`LLM 输出达到 max_tokens 上限（${maxTokens}）`);
    this.name = 'LlmOutputTruncatedError';
  }
}

interface TokenUsage {
  prompt: number | null;
  completion: number | null;
  total: number | null;
  cached: number | null;
}

function tokenNumber(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : null;
}

function readUsage(raw: any): TokenUsage {
  const prompt = tokenNumber(raw?.prompt_tokens);
  const completion = tokenNumber(raw?.completion_tokens);
  return {
    prompt,
    completion,
    total: tokenNumber(raw?.total_tokens) ?? (prompt !== null && completion !== null ? prompt + completion : null),
    cached: tokenNumber(raw?.prompt_tokens_details?.cached_tokens),
  };
}

function unsupportedResponseFormat(status: number, body: string): boolean {
  return (status === 400 || status === 422)
    && /response[_ ]format|json[_ ]schema|structured output/i.test(body)
    && /unsupported|not supported|does not support|unknown|unrecognized|not allowed|invalid/i.test(body);
}

/**
 * LLM 网关：OpenAI 兼容协议（内网 vLLM/Ollama / Azure OpenAI / 公网 API 可配置切换）。
 * 硬性约束：AI_ENABLED=false 时全功能可用，本服务直接拒绝（调用方降级为模板）。
 */
@Injectable()
export class LlmGatewayService {
  private readonly log = new Logger('LlmGateway');
  private failStreak = 0;
  private circuitOpenUntil = 0;
  private readonly unsupportedJsonSchemaModels = new Set<string>();

  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly usage: AiUsageService,
  ) {}

  async chat(messages: LlmMessage[], opts: LlmChatOptions = {}): Promise<LlmChatResponse> {
    if (!this.cfg.aiEnabled && !opts.ignoreGlobalSwitch) {
      throw new ServiceUnavailableException('AI 未启用（AI_ENABLED=false），已降级为本地模板');
    }
    if (Date.now() < this.circuitOpenUntil) {
      throw new ServiceUnavailableException('AI 熔断中（连续失败），稍后自动恢复');
    }
    const timeoutMs = opts.timeoutMs ?? this.cfg.aiTimeoutMs;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) {
      throw new RangeError('LLM timeoutMs 必须是 1 到 2147483647 之间的整数');
    }
    const baseUrl = opts.endpoint?.baseUrl ?? this.cfg.aiBaseUrl;
    const apiKey = opts.endpoint?.apiKey ?? this.cfg.aiKey;
    const model = opts.endpoint?.model ?? this.cfg.aiModel;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    // v3.36：推理模型思维链开关——disableThinking 时带 thinking 参数；网关不识别该参数会 400，回落重试不带
    const schemaCacheKey = `${baseUrl.replace(/\/+$/, '')}|${model}`;
    let responseFormatEnabled = Boolean(
      opts.responseFormat && !this.unsupportedJsonSchemaModels.has(schemaCacheKey),
    );
    const buildBody = (withThinking: boolean, withResponseFormat: boolean) => {
      const body: Record<string, unknown> = {
        model,
        messages,
        max_tokens: opts.maxTokens ?? 512,
        temperature: opts.temperature ?? 0.3,
      };
      if (withThinking && opts.disableThinking) body.thinking = { type: 'disabled' };
      if (withResponseFormat && opts.responseFormat) body.response_format = opts.responseFormat;
      return JSON.stringify(body);
    };
    const doFetch = (payload: string) => fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: payload,
      signal: ctrl.signal,
    });

    /** 每个真实 HTTP 请求独立留痕；写用量失败只记服务日志，不阻断已取得的模型结果。 */
    const execute = async (payload: string, internalRetry: number) => {
      const started = Date.now();
      let res: Response;
      try {
        res = await doFetch(payload);
      } catch (e: any) {
        const timedOut = e?.name === 'AbortError';
        await this.usage.recordSafe(opts.usage, {
          provider: 'openai_compatible', model, internalRetry,
          status: 'error', httpStatus: null, latencyMs: Date.now() - started,
          errorCode: timedOut ? 'TIMEOUT' : 'NETWORK', usage: null,
        });
        if (timedOut) {
          const duration = timeoutMs >= 1000 ? `${Math.ceil(timeoutMs / 1000)} 秒` : `${timeoutMs} 毫秒`;
          throw new Error(`LLM 请求超时（${duration}）`);
        }
        throw e;
      }
      const requestId = res.headers.get('x-request-id');
      if (!res.ok) {
        const errorText = await res.text();
        await this.usage.recordSafe(opts.usage, {
          provider: 'openai_compatible', model, internalRetry, requestId,
          status: 'error', httpStatus: res.status, latencyMs: Date.now() - started,
          errorCode: `HTTP_${res.status}`, usage: null,
        });
        return { res, data: null as any, usage: null as TokenUsage | null, errorText };
      }
      try {
        const data = await res.json() as any;
        const tokenUsage = readUsage(data?.usage);
        await this.usage.recordSafe(opts.usage, {
          provider: 'openai_compatible', model, internalRetry,
          requestId: requestId ?? (typeof data?.id === 'string' ? data.id : null),
          status: 'success', httpStatus: res.status, latencyMs: Date.now() - started,
          usage: tokenUsage,
        });
        return { res, data, usage: tokenUsage, errorText: '' };
      } catch (e) {
        await this.usage.recordSafe(opts.usage, {
          provider: 'openai_compatible', model, internalRetry, requestId,
          status: 'error', httpStatus: res.status, latencyMs: Date.now() - started,
          errorCode: 'INVALID_JSON', usage: null,
        });
        throw e;
      }
    };

    try {
      let internalRetry = 0;
      let thinkingEnabled = Boolean(opts.disableThinking);
      let result = await execute(buildBody(thinkingEnabled, responseFormatEnabled), internalRetry);
      const retryWithoutSchemaIfRejected = async () => {
        if (
          result.res.ok
          || !responseFormatEnabled
          || !unsupportedResponseFormat(result.res.status, result.errorText)
        ) return;
        this.unsupportedJsonSchemaModels.add(schemaCacheKey);
        this.log.warn(`LLM 端点不支持 JSON Schema 输出，后续请求将使用严格 JSON 解析（model=${model}）`);
        responseFormatEnabled = false;
        internalRetry += 1;
        result = await execute(buildBody(thinkingEnabled, false), internalRetry);
      };
      await retryWithoutSchemaIfRejected();
      // thinking 参数不被识别（常见 400 invalid parameter）→ 去掉重试一次；两次都是真实调用，分别统计
      if (!result.res.ok && result.res.status === 400 && opts.disableThinking && thinkingEnabled) {
        thinkingEnabled = false;
        internalRetry += 1;
        result = await execute(buildBody(thinkingEnabled, responseFormatEnabled), internalRetry);
        await retryWithoutSchemaIfRejected();
      }
      if (!result.res.ok) throw new Error(`LLM HTTP ${result.res.status}`);
      const data = result.data;
      const text = data?.choices?.[0]?.message?.content ?? '';
      const finishReason = typeof data?.choices?.[0]?.finish_reason === 'string'
        ? data.choices[0].finish_reason
        : null;
      // 用量已按 HTTP 成功记录；后续输出为空、JSON 解析或业务校验失败不会抹掉已消耗 Token。
      if (!text && finishReason === 'length') {
        throw new LlmOutputTruncatedError(opts.maxTokens ?? 512, result.usage?.total ?? 0);
      }
      this.failStreak = 0;
      return {
        text,
        tokensUsed: result.usage?.total ?? 0,
        finishReason,
        responseFormatApplied: responseFormatEnabled,
      };
    } catch (e) {
      this.failStreak++;
      if (this.failStreak >= 5) {
        this.circuitOpenUntil = Date.now() + 10 * 60_000;
        this.log.warn('LLM 连续失败 5 次，熔断 10 分钟');
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  get circuitOpen(): boolean {
    return Date.now() < this.circuitOpenUntil;
  }
}
