import { BadRequestException, Injectable, Inject, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { LlmGatewayService } from '../../ai/llm-gateway.service';
import { AnalysisService } from '../analysis/analysis.service';
import { CompareService } from '../compare/compare.service';
import { APP_CONFIG } from '../../core/config/configuration';
import { AppConfig } from '../../core/config/configuration';
import { AiSetting } from '../ai-suggest/entities/ai-setting.entity';
import { AiLlmProfile } from '../ai-suggest/entities/ai-llm-profile.entity';
import {
  buildTaskLineBalancePrompt, parseTaskLineBalanceSuggestions,
  type LineBalanceAction, type LineBalanceStation,
} from './line-balance-suggestions';

/**
 * AI 洞察服务（v3.53）：统一收敛「诊断 / 解读」两类纯文案生成。
 * 诊断使用 AI 配置页当前生效的 provider；禁用或调用失败时显式报错。
 * 对比解读仍保留既有模板降级。LLM 文案经 sanitize 剥离定量，结果标记 pending_review。
 */
@Injectable()
export class AiInsightService {
  constructor(
    private readonly llm: LlmGatewayService,
    private readonly analysis: AnalysisService,
    private readonly compare: CompareService,
    @InjectDataSource() private readonly ds: DataSource,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
  ) {}

  /** 工位诊断（T1）：基于分析结果生成根因诊断 + 3 条改善方向（纯文案） */
  async diagnose(
    stationId: string,
    taskId?: string | null,
    source?: 'manual' | 'ai_assisted',
  ): Promise<{ report: string; status: string; generated_by: string; model: string }> {
    const analysis = await this.analysis.analyzeStation(stationId, taskId, source);
    const ctx = this.buildDiagnoseContext(analysis);
    const endpoint = await this.effectiveAi();
    if (!endpoint.enabled) {
      throw new ServiceUnavailableException('AI 诊断未启用；请在 AI 配置页开启服务后重试。');
    }
    const text = await this.llm.chat(
      [
        { role: 'system', content: DIAGNOSE_SYSTEM_PROMPT },
        { role: 'user', content: ctx },
      ],
      {
        maxTokens: 600, temperature: 0.3, ignoreGlobalSwitch: true,
        endpoint: { baseUrl: endpoint.baseUrl, apiKey: endpoint.apiKey, model: endpoint.model },
      },
    );
    return {
      report: this.sanitize(text.text),
      status: 'pending_review',
      generated_by: 'ai',
      model: endpoint.model,
    };
  }

  /** Task-level line balance advice; preview-only and deliberately not persisted. */
  async generateLineBalanceSuggestions(taskId: string, lineId: string) {
    const line = await this.analysis.analyzeLine(lineId, undefined, taskId);
    if (!line.rows?.length) {
      throw new BadRequestException('任务中暂无已分解工位，无法生成线平衡建议。');
    }

    const stations: LineBalanceStation[] = [];
    for (const row of line.rows) {
      const stationAnalysis = await this.analysis.analyzeStation(row.station_id, taskId);
      const detail = Array.isArray(stationAnalysis.detail)
        ? stationAnalysis.detail as LineBalanceAction[]
        : [];
      const actions = [...detail]
        .sort((a, b) => Number(b.std_time) - Number(a.std_time))
        .slice(0, 8)
        .sort((a, b) => Number(a.seq) - Number(b.seq));
      stations.push({
        station_id: String(row.station_id),
        station_code: String(row.station_code ?? row.station_id),
        name: String(row.name ?? row.station_code ?? row.station_id),
        version: Number(row.version) || 1,
        seq_no: Number(row.seq_no) || stations.length + 1,
        ct_s: Number(row.ct_s) || 0,
        tt_s: Number(row.tt_s) || 0,
        va_pct: Number(row.va_pct) || 0,
        element_count: Number(row.element_count) || detail.length,
        actions,
      });
    }

    const endpoint = await this.effectiveAi();
    if (!endpoint.enabled) {
      throw new ServiceUnavailableException('AI 建议未启用；请在 AI 配置页开启服务后重试。');
    }
    const context = buildTaskLineBalancePrompt({
      task_id: taskId,
      balance_rate: Number(line.balance_rate) || 0,
      expected_station_count: Number(line.expected_station_count) || line.rows.length,
      stations,
      missing_station_ids: Array.isArray(line.missing_station_ids) ? line.missing_station_ids : [],
    });
    const response = await this.llm.chat(
      [
        { role: 'system', content: LINE_BALANCE_SYSTEM_PROMPT },
        { role: 'user', content: context },
      ],
      {
        maxTokens: 1800, temperature: 0.25, ignoreGlobalSwitch: true,
        endpoint: { baseUrl: endpoint.baseUrl, apiKey: endpoint.apiKey, model: endpoint.model },
      },
    );

    let parsed: ReturnType<typeof parseTaskLineBalanceSuggestions>;
    try {
      parsed = parseTaskLineBalanceSuggestions(response.text, stations);
    } catch (error) {
      throw new UnprocessableEntityException(
        error instanceof Error ? `AI 建议格式无效：${error.message}` : 'AI 建议格式无效，未能解析响应。',
      );
    }

    return {
      task_id: taskId,
      generated_at: new Date().toISOString(),
      generated_by: 'ai',
      status: 'pending_review',
      model: endpoint.model,
      balance_rate: Number(line.balance_rate) || 0,
      station_count: Number(line.station_count) || 0,
      expected_station_count: Number(line.expected_station_count) || line.rows.length,
      missing_station_ids: Array.isArray(line.missing_station_ids) ? line.missing_station_ids : [],
      discarded_count: parsed.discarded_count,
      suggestions: parsed.suggestions,
    };
  }

  /** Use the same active provider profile/settings as AI waste analysis. */
  private async effectiveAi(): Promise<{ enabled: boolean; baseUrl: string; apiKey: string; model: string }> {
    const rows = await this.ds.getRepository(AiSetting).find();
    const map = new Map(rows.map((row) => [row.setting_key, String(row.setting_value ?? '')]));
    const setting = (key: string) => {
      const value = map.get(key);
      return value !== undefined && value !== '' ? value : undefined;
    };
    const active = await this.ds.getRepository(AiLlmProfile).findOne({ where: { enabled: true } });
    return {
      enabled: setting('ai_enabled') !== undefined
        ? setting('ai_enabled') === '1'
        : this.cfg.aiSuggestEnabled,
      baseUrl: active?.base_url || setting('llm_base_url') || this.cfg.aiLlmBaseUrl,
      apiKey: (active?.api_key || setting('llm_api_key')) || this.cfg.aiLlmApiKey,
      model: active?.model || setting('llm_model') || this.cfg.aiLlmModel,
    };
  }

  /** 对比差异解读（T2）：基于前后版本生成解读 + 倒退预警；当前仍保留既有模板降级。 */
  async interpretDiff(
    stationId: string,
    v1?: string,
    v2?: string,
    taskId?: string | null,
    source?: 'manual' | 'ai_assisted',
  ): Promise<{ interpretation: string; regressionWarnings: string[]; status: string; generated_by: string; model: string }> {
    const cmp = await this.compare.compareVersions(stationId, { v1, v2, task_id: taskId ?? undefined, source } as any);
    const regressionWarnings = this.buildRegressionWarnings(cmp);
    const ctx = this.buildInterpretContext(cmp);
    let interpretation: string;
    let generatedBy = 'ai';
    let model = this.cfg?.aiModel ?? 'llm';
    try {
      const text = await this.llm.chat(
        [
          { role: 'system', content: INTERPRET_SYSTEM_PROMPT },
          { role: 'user', content: ctx },
        ],
        { maxTokens: 500, temperature: 0.3 },
      );
      interpretation = this.sanitize(text.text);
    } catch {
      interpretation = this.templateInterpret(cmp);
      generatedBy = 'template';
      model = 'template';
    }
    return { interpretation, regressionWarnings, status: 'pending_review', generated_by: generatedBy, model };
  }

  // ── 上下文构建（真实数字作为 LLM 背景，输出经 sanitize 剥离定量）──

  private idleSum(arr: any[]): number {
    return Array.isArray(arr) ? arr.reduce((a: number, b: any) => a + Number(b?.dur_s ?? 0), 0) : 0;
  }

  private buildDiagnoseContext(analysis: any): string {
    const m = analysis.metrics ?? {};
    const hands = analysis.hands ?? {};
    const idle = hands.idle ?? {};
    const wastes = Array.isArray(analysis.wastes) ? analysis.wastes.slice(0, 8) : [];
    const wasteLines = wastes.map((w: any) => `- ${w.waste}：占比 ${w.pct}%，证据：${w.evidence ?? ''}`).join('\n');
    const pending = Array.isArray(analysis.pending) ? analysis.pending.length : 0;
    return [
      `工位指标：周期CT=${m.ct}s，节拍TT=${m.tt}s，TT-Gap=${m.tt_gap}s`,
      `VA/RNVA/NVA 占比：${m.va_pct}% / ${m.rnva_pct}% / ${m.nva_pct}%`,
      `要素数=${m.element_count}，异常要素=${m.outlier_count}`,
      `双手空闲：左=${this.idleSum(idle.L)}s，右=${this.idleSum(idle.R)}s，双手同时=${this.idleSum(idle.both)}s`,
      `待复核要素=${pending} 项`,
      `浪费清单（Top${wastes.length}）：\n${wasteLines || '（无）'}`,
    ].join('\n');
  }

  private buildInterpretContext(cmp: any): string {
    const prev = cmp.prev?.metrics ?? {};
    const curr = cmp.curr?.metrics ?? {};
    return [
      `对比版本：v${cmp.prev?.version} → v${cmp.curr?.version}`,
      `周期CT：前=${prev.ct}s，后=${curr.ct}s，ΔCT=${cmp.delta_ct}s`,
      `VA占比：前=${prev.va_pct}% → 后=${curr.va_pct}%`,
      `RNVA占比：前=${prev.rnva_pct}% → 后=${curr.rnva_pct}%`,
      `NVA占比：前=${prev.nva_pct}% → 后=${curr.nva_pct}%`,
      `要素配对率=${cmp.pairing_rate}%`,
      `新增要素=${cmp.added?.length ?? 0} 项，移除=${cmp.removed?.length ?? 0} 项`,
      `系统预警：${(cmp.warnings ?? []).join('；') || '无'}`,
    ].join('\n');
  }

  private buildRegressionWarnings(cmp: any): string[] {
    const prev = cmp.prev?.metrics ?? {};
    const curr = cmp.curr?.metrics ?? {};
    const prevCt = Number(cmp.prev?.ct ?? prev.ct ?? 0);
    const currCt = Number(cmp.curr?.ct ?? curr.ct ?? 0);
    const w: string[] = [];
    if (Number(curr.nva_pct) > Number(prev.nva_pct)) w.push('NVA 占比上升，存在改善倒退风险');
    // ΔCT 口径（compare 服务）：delta_ct = prev.ct - curr.ct，正=改善；CT 增加 ⟺ curr.ct > prev.ct
    if (currCt > prevCt) w.push('周期 CT 增加，整体效率下降');
    if ((cmp.pairing_rate ?? 100) < 60) w.push('前后要素配对率偏低，建议以工位级 ΔCT 为准');
    return w;
  }

  // ── 模板降级（AI 未启用 / 调用失败时，规则口径概览）──

  private templateInterpret(cmp: any): string {
    const prev = cmp.prev?.metrics ?? {};
    const curr = cmp.curr?.metrics ?? {};
    const delta = Number(cmp.delta_ct); // 口径：prev.ct - curr.ct，正=CT 下降=效率提升
    const trend = delta > 0 ? '效率提升' : delta < 0 ? '效率下降' : '持平';
    return [
      `【系统模板解读】v${cmp.prev?.version} → v${cmp.curr?.version}：周期 CT ${prev.ct}s → ${curr.ct}s（${trend}，ΔCT ${delta}s）。`,
      `VA 占比 ${prev.va_pct}% → ${curr.va_pct}%，NVA 占比 ${prev.nva_pct}% → ${curr.nva_pct}%。`,
      `（AI 解读未启用或暂不可用，以上为规则口径对比；启用 AI 后可获取变化归因。）`,
    ].join('\n');
  }

  /** 铁律②：剥离 LLM 可能夹带的定量数字（百分比/秒数/金额），保留序数词（如「3条」） */
  private sanitize(text: string): string {
    return String(text ?? '')
      .replace(/\d+(?:\.\d+)?\s*%/g, '[比例由系统计算]')
      .replace(/\d+(?:\.\d+)?\s*秒/g, '[时长由系统计算]')
      .replace(/\d+(?:\.\d+)?\s*sec/gi, '[时长由系统计算]')
      .replace(/\d+(?:\.\d+)?\s*s(?![a-zA-Z])/gi, '[时长由系统计算]')
      .replace(/[¥$]\s*\d+(?:\.\d+)?/g, '[金额由系统计算]')
      .trim();
  }
}

const DIAGNOSE_SYSTEM_PROMPT = `你是工业工程(IE)分析助手。基于给定的工位动作分析结果，用简体中文输出两部分：
1) 一句话根因诊断（为什么该工位效率/增值比偏低）；
2) 3 条具体、可落地的改善方向（每条一句话）。
严格要求：纯定性描述，绝对不要输出任何具体秒数、百分比数值、金额；不要编造数据；用 Markdown 有序列表呈现改善方向。`;

const LINE_BALANCE_SYSTEM_PROMPT = `你是工业工程(IE)线平衡改善助手。只基于输入的任务锁定工位、动作要素和工时负荷，提出待现场评估的跨工位平衡建议。
必须遵守：任务范围内分析；不能把不同作业段的相似描述当作同一动作；不能虚构工位、动作序号、数据、节省量或达标承诺；不得建议绕过工艺顺序、质量、安全、人体工学、设备能力或人员资质约束。对转移、合并、自动化等措施，必须标明需相关责任方验证。
仅输出符合用户给定字段的 JSON 数组，不要输出 Markdown 或额外说明。建议只是待评估项，不是已批准的工艺决定。`;

const INTERPRET_SYSTEM_PROMPT = `你是工业工程(IE)分析助手。基于给定的前后版本对比数据，用简体中文输出：
1) 变化解读（效率/NVA/VA 发生了什么变化及可能原因）；
2) 若存在改善倒退（如 NVA 占比上升、CT 增加），明确给出「倒退预警」及建议。
严格要求：纯定性描述，绝对不要输出任何具体秒数、百分比数值、金额；不要编造数据。`;
