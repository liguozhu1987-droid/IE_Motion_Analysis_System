import {
  BadRequestException, ConflictException, Injectable, NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';
import { AuthUser } from '../../auth/auth-user.interface';
import { createHash, randomUUID } from 'node:crypto';
import { BaseRepository } from '../../core/database/base.repository';
import { RulesService } from '../../core/rules/rules.service';
import { TaskScopeService } from '../../core/task-scope/task-scope.service';
import { ImprovementCase } from '../../entities/improvement-case.entity';
import { Improvement } from '../../entities/improvement.entity';
import { Element } from '../../entities/element.entity';
import { AiSuggestion } from '../ai-suggest/entities/ai-suggestion.entity';
import { AnalysisService } from '../analysis/analysis.service';
import { StationsService } from '../stations/stations.service';
import { SuggestionsService } from '../suggestions/suggestions.service';
import { AiSuggestService } from '../ai-suggest/ai-suggest.service';
import { AiWasteService } from '../ai-waste/ai-waste.service';
import { currentTenantId } from '../../tenant/tenant-context';
import { round2 } from '../../core/shared/util';
import { estimateSaveSeconds, scoreBatch } from '../../core/improvement/scoring';
import {
  AI_WASTE_REJECT_REASON_CODES, REJECT_REASON_CODES, SCORING_MODEL_VERSION,
  type AiWasteRejectReasonCode,
} from '../../core/improvement/constants';
import { draftFiveW, inferMotionEconomy, inferMotionEconomyFromRules, isCompleteFiveW } from '../../core/improvement/case-helpers';
import {
  CaseElementMappingGroupDto, CreateCaseDto, PromoteCasesDto, ReviewCaseDto, SaveCaseAttributionDto,
  UpdateActualsDto, UpdateCaseDto, VerifyCaseDto,
} from './dto';

class CaseRepository extends BaseRepository<ImprovementCase> {
  protected entityTarget() { return ImprovementCase; }
}
class ImprovementRepository extends BaseRepository<Improvement> {
  protected entityTarget() { return Improvement; }
}

/** 5W1H 审核前必填字段（what/why/how 各 ≥8 字） */
const REQUIRED_FIVE_W = ['what', 'why', 'how'] as const;

interface PreparedCase {
  source_ref: string;
  waste_type: string;
  waste_evidence?: string | null;
  trigger_ids?: string | null;
  five_w: unknown;
  ecrs: string;
  /** 逗号分隔 ME 编码；'NONE' 表示显式无适用原则 */
  motion_economy: string;
  measure: string;
  est_save_s: number;
  difficulty: number;
  risk_flags?: string | null;
  validation_trace?: string | null;
  prompt_version?: string | null;
  element_ids: string[];
  element_seqs: number[];
  va_classes: Record<string, string>;
}

interface AiSuggestionPromotionOptions {
  suggestionId?: string;
  measure?: string;
}

/**
 * 改善闭环 Case 服务（阶段 1）。
 *
 * 职责：
 *  - 统一承载「VA/浪费依据 → 5W1H → ECRS/动作经济措施 → 人工决策 → 实施 → 实际节省」；
 *  - Case 审核通过后写 t_improvement，带 case_id 双向溯源；
 *  - 拒绝原因码 R1–R8 / AI 浪费专属 AW1–AW8 与汇总查询；
 *  - 数字一律服务端计算（ScoringService），不信任外部传入的 priority/annual_yuan。
 */
@Injectable()
export class ImprovementCasesService {
  private readonly cases: CaseRepository;
  private readonly imps: ImprovementRepository;

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly stations: StationsService,
    private readonly analysis: AnalysisService,
    private readonly rules: RulesService,
    private readonly scope: TaskScopeService,
    private readonly suggestions: SuggestionsService,
    private readonly aiSuggest: AiSuggestService,
    private readonly aiWaste: AiWasteService,
  ) {
    this.cases = new CaseRepository(ds);
    this.imps = new ImprovementRepository(ds);
  }

  /** 控制器用它做资源级读/写守卫（Case 路径参数不是 station_id） */
  async assertTaskReadable(taskId: string, user: AuthUser): Promise<void> {
    await this.scope.readableTask(user, taskId);
  }

  async stationIdOf(caseId: string): Promise<string> {
    const row = await this.cases.findOne({ case_id: caseId } as any);
    if (!row) throw new NotFoundException(`Case ${caseId} 不存在`);
    return row.station_id;
  }

  async taskIdOf(caseId: string): Promise<string | null> {
    const row = await this.cases.findOne({ case_id: caseId } as any);
    if (!row) throw new NotFoundException(`Case ${caseId} 不存在`);
    return row.task_id ?? null;
  }

  private ruleFingerprint(): string {
    const s = this.rules.snapshot();
    return ['va_rules', 'waste_triggers', 'ecrsa_map', 'motion_standard', 'motion_economy']
      .map((k) => `${k}:${s[k]?.version ?? '?'}`).join('|').slice(0, 128);
  }

  /** 动作经济原则：优先 motion_economy 规则集，规则缺失时回退内置关键词 */
  private inferMe(measure: string): string[] {
    try {
      return inferMotionEconomyFromRules(measure, this.rules.getActive('motion_economy').json);
    } catch {
      return inferMotionEconomy(measure);
    }
  }

  private parse<T>(raw: string | null, fallback: T): T {
    if (!raw) return fallback;
    try { return JSON.parse(raw) as T; } catch { return fallback; }
  }

  private async elementTypesOfCase(c: ImprovementCase): Promise<string[]> {
    const elementIds = this.parse<string[]>(c.element_ids, []);
    if (elementIds.length === 0) return [];
    const elements = await this.ds.getRepository(Element).find({
      where: {
        element_id: In(elementIds),
        tenant_id: c.tenant_id,
        station_id: c.station_id,
        bol_version: c.bol_version,
        source: c.element_source,
      } as any,
      select: { type: true } as any,
    });
    return [...new Set(elements.map((element) => element.type).filter(Boolean))].sort();
  }

  private toVo(c: ImprovementCase, selectedVersion?: number) {
    return {
      case_id: c.case_id,
      tenant_id: c.tenant_id,
      task_id: c.task_id ?? null,
      station_id: c.station_id,
      line_id: c.line_id,
      bol_version: Number(c.bol_version),
      selected_bol_version: selectedVersion ?? null,
      needs_review: selectedVersion !== undefined && Number(c.bol_version) !== selectedVersion,
      element_source: c.element_source,
      producer: c.producer,
      source_ref: c.source_ref ?? null,
      rule_versions: c.rule_versions ?? null,
      prompt_version: c.prompt_version ?? null,
      element_ids: this.parse<string[]>(c.element_ids, []),
      element_seqs: this.parse<number[]>(c.element_seqs, []),
      va_classes: this.parse<Record<string, string>>(c.va_classes, {}),
      waste_type: c.waste_type ?? null,
      waste_evidence: c.waste_evidence ?? null,
      trigger_ids: c.trigger_ids ?? null,
      five_w: this.parse<Record<string, string> | null>(c.five_w, null),
      ecrs: c.ecrs ?? null,
      motion_economy: c.motion_economy ? c.motion_economy.split(',').filter(Boolean) : [],
      measure: c.measure,
      est_save_s: Number(c.est_save_s ?? 0),
      priority: Number(c.priority ?? 0),
      tier: c.tier ?? null,
      difficulty: Number(c.difficulty ?? 1),
      risk_flags: (c.risk_flags ?? '').split('|').filter(Boolean),
      validation_trace: this.parse<unknown>(c.validation_trace, null),
      scoring_model: c.scoring_model ?? null,
      status: c.status,
      reviewed_by: c.reviewed_by ?? null,
      reviewed_at: c.reviewed_at ?? null,
      reject_code: c.reject_code ?? null,
      reject_reason: c.reject_reason ?? null,
      decision_reason: c.decision_reason ?? null,
      imp_id: c.imp_id ?? null,
      owner: c.owner ?? null,
      due: c.due ?? null,
      actual_measure: c.actual_measure ?? null,
      actual_completed_at: c.actual_completed_at ?? null,
      actual_save_s: c.actual_save_s === null || c.actual_save_s === undefined ? null : Number(c.actual_save_s),
      verified_by: c.verified_by ?? null,
      verified_at: c.verified_at ?? null,
      before_ct: c.before_ct === null || c.before_ct === undefined ? null : Number(c.before_ct),
      after_ct: c.after_ct === null || c.after_ct === undefined ? null : Number(c.after_ct),
      after_bol_version: c.after_bol_version === null || c.after_bol_version === undefined
        ? null : Number(c.after_bol_version),
      element_mappings: this.parse<CaseElementMappingGroupDto[] | null>(c.element_mapping_json, null),
      attribution_confirmed_by: c.attribution_confirmed_by ?? null,
      attribution_confirmed_at: c.attribution_confirmed_at ?? null,
      effect_gap: c.effect_gap === null || c.effect_gap === undefined ? null : Number(c.effect_gap),
      effect_ratio: c.effect_ratio === null || c.effect_ratio === undefined ? null : Number(c.effect_ratio),
      created_at: c.created_at,
      updated_at: c.updated_at,
    };
  }

  /** 创建 Case：按任务选定版本 + 来源线反查要素，服务端算 ST/est_save_s */
  async create(stationId: string, dto: CreateCaseDto, operator: string) {
    if (dto.element_source === 'mixed') {
      throw new BadRequestException('element_source 必须是 manual 或 ai_assisted；mixed 只读，不能生成 Case');
    }
    const station = await this.stations.get(stationId);
    const scope = await this.scope.resolveCurrent(stationId, dto.task_id);
    const version = await this.scope.selectedStationVersion(stationId, scope.task_id, station.version);
    const analysis = await this.analysis.analyzeStationAtVersion(
      station, version, scope.task_id, dto.element_source as any,
    );
    const bySeq = new Map<number, any>((analysis.elements ?? []).map((e: any) => [Number(e.seq), e]));
    const seqs = [...new Set((dto.element_seqs ?? []).map((s) => Number(s)).filter((s) => bySeq.has(s)))];
    if (seqs.length === 0) {
      throw new BadRequestException('element_seqs 均不在当前版本/来源线内；请先确认来源线与要素序号');
    }
    const elements = seqs.map((s) => bySeq.get(s)!);
    const involvedStd = round2(elements.reduce((acc, e) => acc + Number(e.std_time || 0), 0));
    const estSave = estimateSaveSeconds(involvedStd, dto.ecrs, dto.factor);

    const fiveW = dto.five_w ? JSON.stringify(dto.five_w) : null;
    const motion = dto.motion_economy === undefined
      ? null
      : (dto.motion_economy.length > 0 ? dto.motion_economy.join(',') : 'NONE');

    const row = await this.cases.create({
      case_id: randomUUID(),
      tenant_id: station.tenant_id,
      task_id: scope.task_id,
      station_id: stationId,
      line_id: station.line_id,
      bol_version: version,
      element_source: dto.element_source,
      producer: dto.producer,
      source_ref: dto.source_ref ?? null,
      rule_versions: this.ruleFingerprint(),
      prompt_version: null,
      element_ids: JSON.stringify(elements.map((e) => e.element_id)),
      element_seqs: JSON.stringify(seqs),
      va_classes: JSON.stringify(Object.fromEntries(elements.map((e) => [e.element_id, e.va_effective ?? e.va_class]))),
      waste_type: dto.waste_type,
      waste_evidence: dto.waste_evidence ?? null,
      trigger_ids: dto.trigger_ids ?? null,
      five_w: fiveW,
      ecrs: dto.ecrs,
      motion_economy: motion,
      measure: dto.measure,
      est_save_s: estSave,
      priority: 0,
      tier: null,
      difficulty: dto.difficulty ?? 1,
      risk_flags: dto.risk_flags ?? null,
      validation_trace: JSON.stringify([{ round: 'C', rule: 'C1', hit: false, reason: `创建：${operator}` }]),
      scoring_model: SCORING_MODEL_VERSION,
      status: 'pending',
      before_ct: round2(Number(analysis.metrics?.ct ?? 0)),
    } as any);
    return this.toVo(row as ImprovementCase, version);
  }

  private assertSource(source: string) {
    if (source !== 'manual' && source !== 'ai_assisted') {
      throw new BadRequestException('element_source 必须是 manual 或 ai_assisted；mixed 只读');
    }
  }

  private toDraftElements(elements: any[]) {
    return elements.map((e) => ({
      seq: Number(e.seq),
      desc: String(e.desc ?? ''),
      hand: e.hand,
      std_time: Number(e.std_time ?? 0),
    }));
  }

  /** 共同落库：去重（producer+source_ref+version）→ 批内评分 → 批量写 Case */
  private async createManyPrepared(
    station: any,
    scope: { task_id: string | null },
    version: number,
    source: string,
    producer: string,
    prepared: PreparedCase[],
    analysis: any,
    operator: string,
  ) {
    if (prepared.length === 0) return { created: 0, skipped: 0, items: [] as any[] };
    const existing = await this.cases.find({
      tenant_id: station.tenant_id, task_id: scope.task_id,
      station_id: station.station_id, producer, bol_version: version,
    } as any, { take: 1000 });
    const taken = new Set(existing.map((r) => r.source_ref).filter(Boolean));
    const fresh = prepared.filter((p) => !taken.has(p.source_ref));
    if (fresh.length === 0 && producer !== 'ai_suggest') {
      return { created: 0, skipped: prepared.length, items: [] as any[] };
    }
    let rows: Record<string, unknown>[] = [];
    if (fresh.length > 0) {
      const scored = scoreBatch(fresh.map((p) => ({
        est_save_s: p.est_save_s,
        difficulty: p.difficulty,
        needsRedlineConfirm: String(p.risk_flags ?? '').includes('needs_quality_redline'),
      })));
      const ct = round2(Number(analysis.metrics?.ct ?? 0));
      const ruleVersions = this.ruleFingerprint();
      rows = fresh.map((p, i) => ({
        case_id: randomUUID(),
        tenant_id: station.tenant_id,
        task_id: scope.task_id,
        station_id: station.station_id,
        line_id: station.line_id,
        bol_version: version,
        element_source: source,
        producer,
        source_ref: p.source_ref,
        rule_versions: ruleVersions,
        prompt_version: p.prompt_version ?? null,
        element_ids: JSON.stringify(p.element_ids),
        element_seqs: JSON.stringify(p.element_seqs),
        va_classes: JSON.stringify(p.va_classes),
        waste_type: p.waste_type,
        waste_evidence: p.waste_evidence ?? null,
        trigger_ids: p.trigger_ids ?? null,
        five_w: JSON.stringify(p.five_w),
        ecrs: p.ecrs,
        motion_economy: p.motion_economy,
        measure: p.measure,
        est_save_s: round2(p.est_save_s),
        priority: scored[i].priority,
        tier: scored[i].tier,
        difficulty: p.difficulty,
        risk_flags: p.risk_flags ?? null,
        validation_trace: p.validation_trace
          ?? JSON.stringify([{ round: 'C', rule: 'PROMOTE', hit: false, reason: `提升：${operator}` }]),
        scoring_model: scored[i].scoring_model,
        status: 'pending',
        before_ct: ct || null,
        owner: operator,
      }));
    }

    let created: ImprovementCase[];
    if (producer === 'ai_suggest') {
      const freshRefs = fresh.map((p) => p.source_ref);
      const existingRefs = prepared.map((p) => p.source_ref).filter((ref) => !freshRefs.includes(ref));
      created = await this.cases.transaction(async (mgr) => {
        const saved = rows.length > 0 ? await mgr.save(ImprovementCase, rows as any[]) : [];
        const reviewedAt = new Date();
        if (freshRefs.length > 0) {
          const updated = await mgr.update(AiSuggestion, {
            tenant_id: station.tenant_id,
            suggestion_id: In(freshRefs),
            status: '待审',
          } as any, { status: '已采纳', reviewed_by: operator, reviewed_at: reviewedAt } as any);
          if ((updated.affected ?? 0) !== freshRefs.length) {
            throw new ConflictException('AI 建议状态已变化，未创建改善闭环 Case；请刷新后重试');
          }
        }
        if (existingRefs.length > 0) {
          await mgr.update(AiSuggestion, {
            tenant_id: station.tenant_id,
            suggestion_id: In(existingRefs),
            status: '待审',
          } as any, { status: '已采纳', reviewed_by: operator, reviewed_at: reviewedAt } as any);
        }
        return saved as ImprovementCase[];
      });
    } else {
      created = await this.cases.createMany(rows as any) as ImprovementCase[];
    }
    return {
      created: created.length,
      skipped: prepared.length - fresh.length,
      items: created.map((r) => this.toVo(r, version)),
    };
  }

  /** 生产者 1：规则候选 → Case（5W1H 为规则草稿，审核前由人补全） */
  async createFromRule(stationId: string, source: string, taskId: string | null | undefined, operator: string) {
    this.assertSource(source);
    const station = await this.stations.get(stationId);
    const scope = await this.scope.resolveCurrent(stationId, taskId);
    const version = await this.scope.selectedStationVersion(stationId, scope.task_id, station.version);
    const analysis = await this.analysis.analyzeStationAtVersion(station, version, scope.task_id, source as any);
    const result = await this.suggestions.generateCandidates(stationId, scope.task_id, source as any);
    const byId = new Map(analysis.elements.map((e: any) => [e.element_id, e]));
    const ct = Number(analysis.metrics?.ct ?? 0);
    const prepared: PreparedCase[] = [];

    for (const c of result.candidates ?? []) {
      const ids: string[] = Array.isArray(c.element_ids) ? c.element_ids : [];
      const elements = ids.map((id) => byId.get(id)).filter(Boolean) as any[];
      if (elements.length === 0) continue;
      const involvedStd = round2(elements.reduce((acc, e) => acc + Number(e.std_time || 0), 0));
      const five = draftFiveW({
        wasteType: String(c.waste_type),
        evidence: c.evidence,
        measure: String(c.measure),
        note: c.note,
        stationName: station.name,
        lineId: station.line_id,
        elements: this.toDraftElements(elements),
        involvedStd,
        ct,
      });
      const me = this.inferMe(String(c.measure));
      const ref = createHash('sha1')
        .update(`${c.mapping_id ?? 'manual'}|${ids.join(',')}`)
        .digest('hex').slice(0, 24);
      prepared.push({
        source_ref: `rule:${ref}`,
        waste_type: String(c.waste_type),
        waste_evidence: c.evidence ?? null,
        trigger_ids: null,
        five_w: five,
        ecrs: String(c.method),
        motion_economy: me.length > 0 ? me.join(',') : 'NONE',
        measure: String(c.measure),
        est_save_s: Number(c.est_save_s || 0),
        difficulty: Number(c.difficulty || 1),
        risk_flags: c.manual ? 'needs_quality_redline' : null,
        validation_trace: JSON.stringify([{ round: 'C', rule: 'RULE_PROMOTE', hit: false, reason: c.note ?? '' }]),
        prompt_version: null,
        element_ids: elements.map((e) => e.element_id),
        element_seqs: elements.map((e) => Number(e.seq)),
        va_classes: Object.fromEntries(elements.map((e) => [e.element_id, e.va_effective ?? e.va_class])),
      });
      if (prepared.length >= 50) break;
    }
    return this.createManyPrepared(station, scope, version, source, 'rule', prepared, analysis, operator);
  }

  /** 生产者 2/3：AI 建议 / 浪费识别明细 → Case（幂等 source_ref） */
  async promote(stationId: string, dto: PromoteCasesDto, operator: string) {
    this.assertSource(dto.element_source);
    const station = await this.stations.get(stationId);
    const scope = await this.scope.resolveCurrent(stationId, dto.task_id);
    const version = await this.scope.selectedStationVersion(stationId, scope.task_id, station.version);
    const analysis = await this.analysis.analyzeStationAtVersion(
      station, version, scope.task_id, dto.element_source as any,
    );
    return dto.producer === 'ai_suggest'
      ? this.promoteAiSuggestions(station, scope, version, dto.element_source, analysis, operator)
      : this.promoteWasteIssues(station, scope, version, dto.element_source, analysis, operator);
  }

  /** AI 建议单条送入闭环；红线确认与建议状态/Case 写入在服务链路中保持一致。 */
  async adoptAiSuggestion(
    suggestionId: string,
    confirmations: { quality?: { name?: string; date?: string }; ergonomics?: { name?: string; date?: string } } | undefined,
    operator: string,
    explicitTaskId?: string | null,
  ) {
    const context = await this.aiSuggest.prepareCaseAdoption(suggestionId, confirmations, explicitTaskId);
    this.assertSource(context.element_source);

    const existing = await this.cases.findOne({
      tenant_id: context.tenant_id,
      task_id: context.task_id,
      station_id: context.station_id,
      producer: 'ai_suggest',
      source_ref: context.suggestion_id,
      bol_version: context.version,
    } as any);
    if (context.status === '已采纳') {
      if (existing) {
        return {
          case_id: existing.case_id,
          suggestion_id: context.suggestion_id,
          station_id: context.station_id,
          status: existing.status,
          idempotent: true,
        };
      }
      throw new ConflictException('该建议此前已按旧流程转为改善任务，未自动迁移为 Case；请勿重复采纳');
    }

    const station = await this.stations.get(context.station_id);
    const scope = await this.scope.resolveCurrent(context.station_id, context.task_id);
    const version = await this.scope.selectedStationVersion(context.station_id, scope.task_id, station.version);
    if (version !== context.version) {
      throw new ConflictException(`建议基于 v${context.version}，当前任务选定版本为 v${version}；请切换到来源任务或重新生成建议`);
    }
    const analysis = await this.analysis.analyzeStationAtVersion(
      station, version, scope.task_id, context.element_source as any,
    );
    const result = await this.promoteAiSuggestions(
      station, scope, version, context.element_source, analysis, operator,
      { suggestionId, measure: context.measure },
    );
    const row = await this.cases.findOne({
      tenant_id: context.tenant_id,
      task_id: context.task_id,
      station_id: context.station_id,
      producer: 'ai_suggest',
      source_ref: context.suggestion_id,
      bol_version: context.version,
    } as any);
    if (!row) {
      throw new ConflictException('未能为该建议定位可用的改善闭环 Case；请刷新建议列表并检查任务归属及建议状态');
    }
    return {
      case_id: row.case_id,
      suggestion_id: context.suggestion_id,
      station_id: context.station_id,
      status: row.status,
      idempotent: result.created === 0,
    };
  }

  private async promoteAiSuggestions(
    station: any,
    scope: any,
    version: number,
    source: string,
    analysis: any,
    operator: string,
    options: AiSuggestionPromotionOptions = {},
  ) {
    const rows = await this.aiSuggest.pendingForCase(station.station_id, source as any, scope.task_id, options.suggestionId);
    const byId = new Map(analysis.elements.map((e: any) => [e.element_id, e]));
    const ct = Number(analysis.metrics?.ct ?? 0);
    const prepared: PreparedCase[] = [];
    const awaitingConfirmation: string[] = [];
    for (const r of rows as any[]) {
      if (Number(r.version) !== version) continue;
      if (!options.suggestionId && this.aiSuggest.caseAdoptionRequirements(r).length > 0) {
        awaitingConfirmation.push(String(r.suggestion_id));
        continue;
      }
      const ids: string[] = Array.isArray(r.element_ids) ? r.element_ids : [];
      const elements = ids.map((id) => byId.get(id)).filter(Boolean) as any[];
      if (ids.length === 0 || elements.length !== ids.length) {
        if (options.suggestionId) {
          throw new ConflictException(
            `该建议引用的要素不在当前任务选定的 v${version}/${source} 来源线中，未创建改善闭环 Case；请切换到来源任务或重新生成建议`,
          );
        }
        continue;
      }
      const involvedStd = round2(elements.reduce((acc, e) => acc + Number(e.std_time || 0), 0));
      const measure = options.measure ?? String(r.measure ?? '');
      const llmFive = isCompleteFiveW(r.five_w) ? { ...r.five_w, _draft: false } : null;
      const five = llmFive ?? draftFiveW({
        wasteType: String(r.waste_type ?? ''),
        evidence: r.eliminate_basis ?? measure,
        measure,
        note: r.eliminate_basis ?? null,
        stationName: station.name,
        lineId: station.line_id,
        elements: this.toDraftElements(elements),
        involvedStd,
        ct,
      });
      const me = this.inferMe(measure);
      prepared.push({
        source_ref: String(r.suggestion_id),
        waste_type: String(r.waste_type ?? ''),
        waste_evidence: r.eliminate_basis ?? null,
        trigger_ids: null,
        five_w: five,
        ecrs: String(r.method ?? 'S'),
        motion_economy: me.length > 0 ? me.join(',') : 'NONE',
        measure,
        est_save_s: Number(r.est_save_s || 0),
        difficulty: Number(r.difficulty || 1),
        risk_flags: Array.isArray(r.risk_flags) ? (r.risk_flags.join('|') || null) : (r.risk_flags ?? null),
        validation_trace: r.validation_trace ? JSON.stringify(r.validation_trace) : null,
        prompt_version: r.prompt_version ?? null,
        element_ids: elements.map((e) => e.element_id),
        element_seqs: elements.map((e) => Number(e.seq)),
        va_classes: Object.fromEntries(elements.map((e) => [e.element_id, e.va_effective ?? e.va_class])),
      });
      if (prepared.length >= 50) break;
    }
    const result = await this.createManyPrepared(station, scope, version, source, 'ai_suggest', prepared, analysis, operator);
    return { ...result, awaiting_confirmation: awaitingConfirmation.length };
  }

  private async promoteWasteIssues(station: any, scope: any, version: number, source: string, analysis: any, operator: string) {
    const rows = await this.aiWaste.pendingIssuesForCase(station.station_id, source as any, scope.task_id);
    const bySeq = new Map(analysis.elements.map((e: any) => [Number(e.seq), e]));
    const ct = Number(analysis.metrics?.ct ?? 0);
    const aiPrepared: PreparedCase[] = [];
    const manualPrepared: PreparedCase[] = [];
    let awaitingConfirmation = 0;

    for (const r of rows as any[]) {
      if (Number(r.version) !== version) continue;
      if (r.five_w?.assessment_status === 'needs_confirmation') {
        awaitingConfirmation += 1;
        continue;
      }
      const seqs: number[] = Array.isArray(r.element_seqs) ? r.element_seqs.map(Number) : [];
      const elements = seqs.map((s) => bySeq.get(s)).filter(Boolean) as any[];
      if (elements.length === 0) continue;
      const involvedStd = round2(elements.reduce((acc, e) => acc + Number(e.std_time || 0), 0));
      const measure = String(r.suggestion ?? '');
      const llmFive = isCompleteFiveW(r.five_w) ? { ...r.five_w, _draft: false } : null;
      const five = llmFive ?? draftFiveW({
        wasteType: String(r.waste_type ?? ''),
        evidence: r.problem,
        measure,
        note: r.problem,
        stationName: station.name,
        lineId: station.line_id,
        elements: this.toDraftElements(elements),
        involvedStd,
        ct,
      });
      const me = this.inferMe(measure);
      const difficulty = ({ E: 1, C: 1, R: 2, S: 1 } as Record<string, number>)[String(r.ecrs)] ?? 2;
      const item: PreparedCase = {
        source_ref: String(r.issue_id),
        waste_type: String(r.waste_type ?? ''),
        waste_evidence: r.problem ?? null,
        trigger_ids: null,
        five_w: five,
        ecrs: String(r.ecrs ?? 'S'),
        motion_economy: me.length > 0 ? me.join(',') : 'NONE',
        measure,
        est_save_s: Number(r.est_save_s || 0),
        difficulty,
        risk_flags: null,
        validation_trace: r.validation_trace ? JSON.stringify(r.validation_trace) : null,
        prompt_version: null,
        element_ids: elements.map((e) => e.element_id),
        element_seqs: elements.map((e) => Number(e.seq)),
        va_classes: Object.fromEntries(elements.map((e) => [e.element_id, e.va_effective ?? e.va_class])),
      };
      if (r.origin === 'manual') manualPrepared.push(item);
      else aiPrepared.push(item);
      if (aiPrepared.length + manualPrepared.length >= 50) break;
    }

    const ai = await this.createManyPrepared(station, scope, version, source, 'ai_waste', aiPrepared, analysis, operator);
    const manual = await this.createManyPrepared(station, scope, version, source, 'manual', manualPrepared, analysis, operator);
    return {
      created: ai.created + manual.created,
      skipped: ai.skipped + manual.skipped,
      awaiting_confirmation: awaitingConfirmation,
      items: [...ai.items, ...manual.items],
    };
  }

  /** pending Case 的人工补全：5W1H / ECRS / 动作经济 / 措施 */
  async updatePending(caseId: string, dto: UpdateCaseDto, operator: string) {
    const c = await this.cases.findOne({ case_id: caseId } as any);
    if (!c) throw new NotFoundException(`Case ${caseId} 不存在`);
    if (c.status !== 'pending') throw new ConflictException(`Case 状态为「${c.status}」，审核后不可编辑`);
    const patch: Record<string, unknown> = {};
    if (dto.five_w !== undefined) patch.five_w = JSON.stringify({ ...dto.five_w, _draft: false });
    if (dto.ecrs !== undefined) patch.ecrs = dto.ecrs;
    if (dto.motion_economy !== undefined) {
      patch.motion_economy = dto.motion_economy.length > 0 ? dto.motion_economy.join(',') : 'NONE';
    }
    if (dto.measure !== undefined) patch.measure = String(dto.measure).trim();
    if (dto.difficulty !== undefined) patch.difficulty = dto.difficulty;
    if (dto.risk_flags !== undefined) patch.risk_flags = dto.risk_flags || null;
    if (dto.waste_type !== undefined) {
      patch.waste_type = c.producer === 'ai_waste'
        ? this.aiWaste.validateWasteTypeForCase(dto.waste_type)
        : String(dto.waste_type).trim();
    }
    if (Object.keys(patch).length === 0) return this.detail(caseId);
    const trace = this.parse<any[]>(c.validation_trace, []);
    trace.push({ round: 'C', rule: 'EDIT', hit: true, reason: `编辑：${operator}` });
    patch.validation_trace = JSON.stringify(trace.slice(-50));
    await this.cases.update({ case_id: caseId } as any, patch as any);
    return this.detail(caseId);
  }

  /** 批量重算优先级（同一工位/任务/来源线的 pending Case） */
  async rescore(stationId: string, taskId?: string | null, source?: string) {
    const where: Record<string, unknown> = { station_id: stationId, status: 'pending' };
    if (taskId) where.task_id = taskId;
    if (source) where.element_source = source;
    const rows = await this.cases.find(where as any, { order: { created_at: 'ASC' } });
    if (rows.length === 0) return { updated: 0 };
    const station = await this.stations.get(stationId);
    const scored = scoreBatch(rows.map((r) => ({
      est_save_s: Number(r.est_save_s),
      difficulty: Number(r.difficulty ?? 1),
      needsRedlineConfirm: (r.risk_flags ?? '').includes('needs_quality_redline'),
    })));
    await this.cases.transaction(async (mgr) => {
      for (let i = 0; i < rows.length; i += 1) {
        await mgr.update(ImprovementCase, { case_id: rows[i].case_id } as any, {
          priority: scored[i].priority, tier: scored[i].tier, scoring_model: scored[i].scoring_model,
        } as any);
      }
    });
    return { updated: rows.length };
  }

  async list(stationId: string, filters: { task_id?: string; element_source?: string; status?: string; producer?: string; limit?: number }) {
    let selectedVersion: number | undefined;
    if (filters.task_id) {
      const scope = await this.scope.resolveCurrent(stationId, filters.task_id);
      selectedVersion = await this.scope.selectedStationVersion(stationId, scope.task_id);
    }
    const where: Record<string, unknown> = { station_id: stationId };
    if (filters.task_id) where.task_id = filters.task_id;
    if (filters.element_source) where.element_source = filters.element_source;
    if (filters.status) where.status = filters.status;
    if (filters.producer) where.producer = filters.producer;
    const take = Number.isFinite(Number(filters.limit)) && Number(filters.limit) > 0
      ? Math.min(200, Number(filters.limit))
      : 100;
    const rows = await this.cases.find(where as any, {
      order: { priority: 'DESC', est_save_s: 'DESC', created_at: 'DESC' } as any,
      take,
    });
    return { station_id: stationId, items: rows.map((r) => this.toVo(r, selectedVersion)) };
  }

  async detail(caseId: string) {
    const row = await this.cases.findOne({ case_id: caseId } as any);
    if (!row) throw new NotFoundException(`Case ${caseId} 不存在`);
    let selectedVersion: number | undefined;
    if (row.task_id) {
      const scope = await this.scope.resolveCurrent(row.station_id, row.task_id);
      selectedVersion = await this.scope.selectedStationVersion(row.station_id, scope.task_id);
    }
    return this.toVo(row, selectedVersion);
  }

  private assertReviewable(c: ImprovementCase) {
    const fw = this.parse<Record<string, any>>(c.five_w, {});
    if (fw?._draft === true) {
      throw new UnprocessableEntityException({
        message: '5W1H 仍是系统草稿：请打开 Case 补全并保存后再采纳',
        code: 'FIVE_W_DRAFT',
      });
    }
    const missing = REQUIRED_FIVE_W.filter((k) => !fw?.[k] || String(fw[k]).trim().length < 8);
    if (missing.length > 0) {
      throw new UnprocessableEntityException({
        message: `5W1H 不完整：${missing.join(' / ')} 至少 8 字`,
        code: 'FIVE_W_INCOMPLETE',
        missing,
      });
    }
    if (!c.ecrs || !['E', 'C', 'R', 'S'].includes(c.ecrs)) {
      throw new UnprocessableEntityException({ message: '缺少 ECRS 手法', code: 'ECRS_REQUIRED' });
    }
    if (!c.measure || c.measure.trim().length < 10) {
      throw new UnprocessableEntityException({ message: '措施文案至少 10 字', code: 'MEASURE_TOO_SHORT' });
    }
    if (!c.motion_economy) {
      throw new UnprocessableEntityException({
        message: '请声明动作经济原则（无适用时显式传空数组存为 NONE）',
        code: 'MOTION_ECONOMY_REQUIRED',
      });
    }
  }

  async review(caseId: string, dto: ReviewCaseDto, operator: string) {
    const c = await this.cases.findOne({ case_id: caseId } as any);
    if (!c) throw new NotFoundException(`Case ${caseId} 不存在`);
    if (c.status !== 'pending') {
      throw new ConflictException(`Case 状态为「${c.status}」，只有 pending 可决策`);
    }

    if (dto.decision === 'ignored') {
      const reason = String(dto.decision_reason ?? '').trim();
      if (reason.length < 4) throw new BadRequestException('忽略说明至少 4 个字符');
      await this.cases.transaction(async (mgr) => {
        await mgr.update(ImprovementCase, { case_id: caseId } as any, {
          status: 'ignored', decision_reason: reason.slice(0, 256), reviewed_by: operator, reviewed_at: new Date(),
        } as any);
        if (c.producer === 'ai_waste') {
          if (!c.source_ref) throw new ConflictException('AI 浪费 Case 缺少来源问题 ID');
          await this.aiWaste.syncCaseReview({
            issue_id: c.source_ref, tenant_id: c.tenant_id, station_id: c.station_id, version: c.bol_version,
          }, 'ignored', null, operator, mgr);
        }
      });
      return this.detail(caseId);
    }

    if (dto.decision === 'rejected') {
      const allowedCodes = c.producer === 'ai_waste' ? AI_WASTE_REJECT_REASON_CODES : REJECT_REASON_CODES;
      if (!dto.reject_code || !(allowedCodes as readonly string[]).includes(dto.reject_code)) {
        throw new BadRequestException(c.producer === 'ai_waste'
          ? 'AI 浪费 Case 拒绝必须选择原因码 AW1–AW8'
          : '拒绝必须选择原因码 R1–R8');
      }
      const reason = String(dto.reject_reason ?? '').trim();
      if (reason.length < 4) throw new BadRequestException('拒绝说明至少 4 字');
      let aiWasteOrigin: string | null = null;
      const elementTypes = c.producer === 'ai_waste' ? await this.elementTypesOfCase(c) : [];
      await this.cases.transaction(async (mgr) => {
        await mgr.update(ImprovementCase, { case_id: caseId } as any, {
          status: 'rejected', reject_code: dto.reject_code, reject_reason: reason.slice(0, 256),
          reviewed_by: operator, reviewed_at: new Date(),
        } as any);
        if (c.producer === 'ai_waste') {
          if (!c.source_ref) throw new ConflictException('AI 浪费 Case 缺少来源问题 ID');
          const result = await this.aiWaste.syncCaseReview({
            issue_id: c.source_ref, tenant_id: c.tenant_id, station_id: c.station_id, version: c.bol_version,
          }, 'rejected', null, operator, mgr);
          aiWasteOrigin = result.origin;
        }
      });
      if (c.producer === 'ai_waste' && aiWasteOrigin === 'ai') {
        try {
          await this.aiWaste.recordCaseRejectPattern({
            tenant_id: c.tenant_id,
            waste_type: c.waste_type,
            ecrs: c.ecrs,
            element_types: elementTypes,
            reason_code: dto.reject_code as AiWasteRejectReasonCode,
          });
        } catch (error) {
          console.warn(`AI 浪费拒绝反馈聚合失败：${(error as Error).message}`);
        }
      } else if (c.producer === 'ai_suggest') {
        void this.aiSuggest.recordRejectPattern(c.tenant_id, c.waste_type, dto.reject_code, reason)
          .catch((error) => {
            console.warn(`AI 建议拒绝反馈聚合失败：${(error as Error).message}`);
          });
      }
      return this.detail(caseId);
    }

    // accepted：先补全 5W1H/ECRS/动作经济，再写执行任务
    this.assertReviewable(c);
    const elementIds = this.parse<string[]>(c.element_ids, []);
    const elementIdsStr = elementIds.join(',');
    if (elementIdsStr.length > 256) {
      throw new BadRequestException({ message: '涉及要素过多（element_ids>256），请拆分 Case', code: 'ELEMENT_IDS_TOO_LONG' });
    }
    if (String(c.waste_type ?? '').length > 16) {
      throw new BadRequestException('waste_type 超过 16 字，无法写入改善任务');
    }
    const impId = `IMP-${randomUUID().replace(/-/g, '').slice(0, 32)}`;
    const producer = String(c.producer);
    const source = producer === 'manual' ? 'manual' : producer === 'rule' ? 'rule' : 'ai';
    const aiRef = producer === 'ai_suggest' || producer === 'ai_waste'
      ? (c.source_ref ? String(c.source_ref).slice(0, 36) : null)
      : null;

    await this.cases.transaction(async (mgr) => {
      const imp: any = mgr.create(Improvement, {
        imp_id: impId,
        case_id: c.case_id,
        tenant_id: c.tenant_id,
        task_id: c.task_id ?? null,
        station_id: c.station_id,
        element_ids: elementIdsStr,
        waste_type: c.waste_type,
        method: c.ecrs,
        measure: c.measure,
        est_save_s: Number(c.est_save_s ?? 0),
        priority: Number(c.priority ?? 0),
        status: '待实施',
        before_ct: c.before_ct ?? null,
        after_ct: null,
        source,
        ai_suggestion_id: aiRef,
        owner: c.owner ?? operator,
      } as any);
      await mgr.save(imp);
      await mgr.update(ImprovementCase, { case_id: caseId } as any, {
        status: 'accepted', imp_id: impId, reviewed_by: operator, reviewed_at: new Date(),
      } as any);
      if (producer === 'ai_waste') {
        if (!c.source_ref) throw new ConflictException('AI 浪费 Case 缺少来源问题 ID');
        await this.aiWaste.syncCaseReview({
          issue_id: c.source_ref, tenant_id: c.tenant_id, station_id: c.station_id, version: c.bol_version,
        }, 'accepted', impId, operator, mgr);
      }
    });

    return this.detail(caseId);
  }

  async updateActuals(caseId: string, dto: UpdateActualsDto, operator: string) {
    const c = await this.cases.findOne({ case_id: caseId } as any);
    if (!c) throw new NotFoundException(`Case ${caseId} 不存在`);
    if (c.status !== 'accepted') {
      throw new ConflictException(`Case 状态为「${c.status}」，只有 accepted 可回填实施`);
    }
    const patch: Record<string, unknown> = {};
    if (dto.owner !== undefined) patch.owner = dto.owner || null;
    if (dto.due !== undefined) {
      const d = dto.due ? new Date(dto.due) : null;
      if (d && Number.isNaN(d.getTime())) throw new BadRequestException('due 日期无效');
      patch.due = d;
    }
    if (dto.actual_measure !== undefined) patch.actual_measure = String(dto.actual_measure).slice(0, 256) || null;
    if (dto.actual_completed_at !== undefined) {
      const d = dto.actual_completed_at ? new Date(dto.actual_completed_at) : null;
      if (d && Number.isNaN(d.getTime())) throw new BadRequestException('actual_completed_at 日期无效');
      patch.actual_completed_at = d;
    }
    if (dto.actual_save_s !== undefined) {
      const actual = round2(Math.max(0, Number(dto.actual_save_s)));
      if (!Number.isFinite(actual)) throw new BadRequestException('actual_save_s 必须是数字');
      patch.actual_save_s = actual;
      const est = Number(c.est_save_s ?? 0);
      patch.effect_gap = round2(actual - est);
      patch.effect_ratio = est > 0 ? Number((actual / est).toFixed(4)) : null;
    }
    const manualEvidenceChanged =
      (patch.actual_measure !== undefined && patch.actual_measure !== c.actual_measure)
      || (patch.actual_completed_at !== undefined
        && (patch.actual_completed_at as Date | null)?.getTime() !== (c.actual_completed_at as Date | null)?.getTime())
      || (patch.actual_save_s !== undefined
        && (c.actual_save_s === null || c.actual_save_s === undefined
          || patch.actual_save_s !== Number(c.actual_save_s)));
    if (c.verified_at && c.after_ct == null && manualEvidenceChanged) {
      patch.verified_by = null;
      patch.verified_at = null;
    }
    if (Object.keys(patch).length === 0) return this.detail(caseId);

    await this.cases.update({ case_id: caseId } as any, patch as any);

    if (c.imp_id) {
      const impPatch: Record<string, unknown> = {};
      if (patch.actual_measure !== undefined) impPatch.actual_measure = patch.actual_measure;
      if (patch.actual_completed_at !== undefined) impPatch.actual_completed_at = patch.actual_completed_at;
      if (dto.owner !== undefined) impPatch.owner = patch.owner;
      if (dto.due !== undefined) impPatch.due = patch.due;
      if (patch.actual_completed_at) {
        const imp = await this.imps.findOne({ imp_id: c.imp_id } as any);
        if (imp && (imp.status === '待实施' || imp.status === '进行中')) {
          impPatch.status = '已完成';
          impPatch.status_changed_at = new Date();
        }
      }
      if (Object.keys(impPatch).length > 0) {
        await this.imps.update({ imp_id: c.imp_id } as any, impPatch as any);
      }
    }
    return this.detail(caseId);
  }

  async verify(caseId: string, dto: VerifyCaseDto, operator: string) {
    const c = await this.cases.findOne({ case_id: caseId } as any);
    if (!c) throw new NotFoundException(`Case ${caseId} 不存在`);
    if (c.status !== 'accepted') {
      throw new ConflictException(`Case 状态为「${c.status}」，只有 accepted 可效果验证`);
    }
    if (dto.after_ct !== undefined) {
      throw new BadRequestException('复测 CT 只能通过改善对比中的复测版本和要素映射计算，不能手工填写');
    }
    if (c.after_ct !== null && c.after_ct !== undefined) {
      throw new ConflictException('此 Case 已完成复测验证；人工效果确认不能覆盖复测结果');
    }
    if (!String(c.actual_measure ?? '').trim() || !c.actual_completed_at
      || c.actual_save_s === null || c.actual_save_s === undefined) {
      throw new ConflictException('请先保存实际措施、完成日期和实际节省秒数，再进行人工效果确认');
    }
    const patch: Record<string, unknown> = {
      verified_by: operator,
      verified_at: new Date(),
    };
    const actual = c.actual_save_s === null || c.actual_save_s === undefined ? null : Number(c.actual_save_s);
    const est = Number(c.est_save_s ?? 0);
    if (actual !== null) {
      patch.effect_gap = round2(actual - est);
      patch.effect_ratio = est > 0 ? Number((actual / est).toFixed(4)) : null;
    }
    await this.cases.update({ case_id: caseId } as any, patch as any);
    return this.detail(caseId);
  }

  private validateAttributionMappings(
    caseElementIds: string[],
    mappings: CaseElementMappingGroupDto[],
    afterElementIds: Set<string>,
  ) {
    if (!Array.isArray(mappings) || mappings.length === 0) {
      throw new BadRequestException('至少需要一组人工要素映射');
    }
    const expectedBeforeIds = new Set(caseElementIds);
    const seenBeforeIds = new Set<string>();
    const seenAfterIds = new Set<string>();
    for (const [index, mapping] of mappings.entries()) {
      const beforeIds = mapping.before_element_ids ?? [];
      const afterIds = mapping.after_element_ids ?? [];
      const changeType = mapping.change_type;
      if (beforeIds.length === 0 && afterIds.length === 0) {
        throw new BadRequestException(`第 ${index + 1} 组映射必须至少选择一个前版或后版要素`);
      }
      for (const elementId of beforeIds) {
        if (!expectedBeforeIds.has(elementId)) {
          throw new BadRequestException(`前版要素 ${elementId} 不属于此改善措施`);
        }
        if (seenBeforeIds.has(elementId)) {
          throw new BadRequestException(`前版要素 ${elementId} 被重复归因`);
        }
        seenBeforeIds.add(elementId);
      }
      for (const elementId of afterIds) {
        if (!afterElementIds.has(elementId)) {
          throw new BadRequestException(`后版要素 ${elementId} 不属于所选复测版本`);
        }
        if (seenAfterIds.has(elementId)) {
          throw new BadRequestException(`后版要素 ${elementId} 被重复归因`);
        }
        seenAfterIds.add(elementId);
      }

      const validShape = changeType === 'unchanged' || changeType === 'modified'
        ? beforeIds.length === 1 && afterIds.length === 1
        : changeType === 'merged'
          ? beforeIds.length > 1 && afterIds.length === 1
          : changeType === 'split'
            ? beforeIds.length === 1 && afterIds.length > 1
            : changeType === 'removed'
              ? beforeIds.length > 0 && afterIds.length === 0
              : changeType === 'added'
                ? beforeIds.length === 0 && afterIds.length > 0
                : changeType === 'unmatched'
                  ? beforeIds.length > 0
                  : false;
      if (!validShape) {
        throw new BadRequestException(`第 ${index + 1} 组要素数量与变化类型「${changeType}」不匹配`);
      }
      if ((changeType === 'removed' || changeType === 'unmatched') && !mapping.reason?.trim()) {
        throw new BadRequestException(`第 ${index + 1} 组「${changeType}」需填写原因`);
      }
    }
    if (seenBeforeIds.size !== expectedBeforeIds.size) {
      const missing = [...expectedBeforeIds].filter((elementId) => !seenBeforeIds.has(elementId));
      throw new BadRequestException(`尚未处理全部改善前要素：${missing.join(', ')}`);
    }
  }

  async saveAttribution(caseId: string, dto: SaveCaseAttributionDto, operator: string) {
    const row = await this.cases.findOne({
      case_id: caseId,
      tenant_id: currentTenantId() ?? 'DEFAULT',
    } as any);
    if (!row) throw new NotFoundException(`Case ${caseId} 不存在`);
    if (!row.task_id) throw new ConflictException('历史无任务 Case 不能关联产线复测版本');
    if (row.status !== 'accepted') throw new ConflictException('只有已采纳的改善措施可以进行人工归因');
    if (!row.actual_completed_at) throw new ConflictException('请先回填措施实施完成时间，再关联复测版本');
    if (row.after_ct !== null && row.after_ct !== undefined) {
      throw new ConflictException('已完成复测验证的 Case 归因快照已锁定；如需再次复测请建立新 Case');
    }

    const scope = await this.scope.resolveCurrent(row.station_id, row.task_id);
    const baselineVersion = await this.scope.selectedStationVersion(row.station_id, scope.task_id);
    if (Number(row.bol_version) !== baselineVersion) {
      throw new ConflictException('Case 基线版本与任务封存基线不一致，不能用于本次产线对比');
    }
    const afterVersion = Number(dto.after_bol_version);
    if (!Number.isInteger(afterVersion) || afterVersion <= baselineVersion) {
      throw new BadRequestException('复测版本必须晚于任务锁定的改善前基线版本');
    }
    const station = await this.stations.get(row.station_id);
    const before = await this.analysis.analyzeStationAtVersion(
      station, baselineVersion, scope.task_id, row.element_source as any,
    );
    const after = await this.analysis.analyzeStationAtVersion(
      station, afterVersion, scope.task_id, row.element_source as any,
    );
    if (!after.elements.length) throw new ConflictException(`复测版 v${afterVersion} 没有同源有效要素`);

    const caseElementIds = [...new Set(this.parse<string[]>(row.element_ids, []))];
    if (caseElementIds.length === 0) throw new ConflictException('此 Case 未关联改善前要素，无法建立人工配对');
    const beforeIds = new Set((before.elements ?? []).map((element: any) => element.element_id));
    if (caseElementIds.some((elementId) => !beforeIds.has(elementId))) {
      throw new ConflictException('Case 引用的改善前要素与封存版本不一致');
    }
    const afterElementRows = (after.elements ?? []) as Array<{ element_id: string; std_time: number }>;
    const afterIds = new Set<string>(afterElementRows.map((element) => element.element_id));
    this.validateAttributionMappings(caseElementIds, dto.mappings, afterIds);

    const normalizedMappings = dto.mappings.map((mapping) => ({
      before_element_ids: [...mapping.before_element_ids],
      after_element_ids: [...mapping.after_element_ids],
      change_type: mapping.change_type,
      reason: mapping.reason?.trim() || null,
    }));
    await this.cases.update({ case_id: caseId, tenant_id: currentTenantId() ?? 'DEFAULT' } as any, {
      after_bol_version: afterVersion,
      element_mapping_json: JSON.stringify(normalizedMappings),
      attribution_confirmed_by: operator,
      attribution_confirmed_at: new Date(),
    } as any);
    return this.detail(caseId);
  }

  async verifyComparison(caseId: string, operator: string) {
    const row = await this.cases.findOne({
      case_id: caseId,
      tenant_id: currentTenantId() ?? 'DEFAULT',
    } as any);
    if (!row) throw new NotFoundException(`Case ${caseId} 不存在`);
    if (row.status !== 'accepted') throw new ConflictException('只有已采纳的改善措施可以复测验证');
    if (!row.task_id || !row.actual_completed_at) {
      throw new ConflictException('请先完成措施实施回填，再进行复测验证');
    }
    if (!row.after_bol_version || !row.element_mapping_json || !row.attribution_confirmed_at) {
      throw new ConflictException('请先保存人工要素映射和复测版本关联');
    }
    if (row.after_ct !== null && row.after_ct !== undefined) {
      throw new ConflictException('此 Case 已完成复测验证；再次复测请建立新 Case');
    }

    const scope = await this.scope.resolveCurrent(row.station_id, row.task_id);
    const baselineVersion = await this.scope.selectedStationVersion(row.station_id, scope.task_id);
    if (Number(row.bol_version) !== baselineVersion) {
      throw new ConflictException('Case 基线版本与任务封存基线不一致，不能用于本次产线对比');
    }
    const station = await this.stations.get(row.station_id);
    const after = await this.analysis.analyzeStationAtVersion(
      station, Number(row.after_bol_version), scope.task_id, row.element_source as any,
    );
    if (!after.elements.length) throw new ConflictException(`复测版 v${row.after_bol_version} 没有同源有效要素`);

    const mappings = this.parse<CaseElementMappingGroupDto[] | null>(row.element_mapping_json, null);
    if (!mappings) throw new ConflictException('人工要素映射快照无效，请重新保存');
    const caseElementIds = [...new Set(this.parse<string[]>(row.element_ids, []))];
    const afterElementRows = (after.elements ?? []) as Array<{ element_id: string; std_time: number }>;
    const afterIds = new Set<string>(afterElementRows.map((element) => element.element_id));
    this.validateAttributionMappings(caseElementIds, mappings, afterIds);
    const stdTimeById = new Map<string, number>(afterElementRows.map((element) => [
      element.element_id,
      Number(element.std_time),
    ]));
    const mappedAfterIds = mappings.flatMap((mapping) => mapping.after_element_ids);
    const afterCt = round2(mappedAfterIds.reduce((total, elementId) => total + (stdTimeById.get(elementId) ?? 0), 0));
    const actual = row.actual_save_s === null || row.actual_save_s === undefined ? null : Number(row.actual_save_s);
    const est = Number(row.est_save_s ?? 0);
    const patch: Record<string, unknown> = {
      verified_by: operator,
      verified_at: new Date(),
      after_ct: afterCt,
    };
    if (actual !== null) {
      patch.effect_gap = round2(actual - est);
      patch.effect_ratio = est > 0 ? Number((actual / est).toFixed(4)) : null;
    }
    await this.cases.update({ case_id: caseId } as any, patch as any);
    if (row.imp_id) {
      const imp = await this.imps.findOne({ imp_id: row.imp_id } as any);
      if (imp && imp.status === '已完成') {
        await this.imps.update({ imp_id: row.imp_id } as any, {
          status: '已验证',
          status_changed_at: new Date(),
          after_ct: afterCt,
        } as any);
      }
    }
    return this.detail(caseId);
  }

  /** 拒绝原因汇总：默认跨来源线聚合；兼容调用方仍可显式按来源线过滤。 */
  async rejectSummary(filters: { station_id?: string; task_id?: string; element_source?: string }) {
    const tid = currentTenantId() ?? 'DEFAULT';
    const qb = this.ds.getRepository(ImprovementCase).createQueryBuilder('c')
      .select('c.reject_code', 'code')
      .addSelect('c.waste_type', 'waste_type')
      .addSelect('c.ecrs', 'ecrs')
      .addSelect('COUNT(*)', 'count')
      .where('c.tenant_id = :tid', { tid })
      .andWhere("c.status = 'rejected'");
    if (filters.station_id) qb.andWhere('c.station_id = :sid', { sid: filters.station_id });
    if (filters.task_id) qb.andWhere('c.task_id = :taskId', { taskId: filters.task_id });
    if (filters.element_source) qb.andWhere('c.element_source = :src', { src: filters.element_source });
    const rows = (await qb
      .groupBy('c.reject_code')
      .addGroupBy('c.waste_type')
      .addGroupBy('c.ecrs')
      .orderBy('COUNT(*)', 'DESC')
      .getRawMany()) as any[];
    return {
      total: rows.reduce((acc, r) => acc + Number(r.count), 0),
      rows: rows.map((r) => ({
        reject_code: r.code,
        waste_type: r.waste_type,
        ecrs: r.ecrs,
        count: Number(r.count),
      })),
    };
  }
}