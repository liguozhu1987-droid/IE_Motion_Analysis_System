import { Injectable, Logger, OnModuleDestroy, OnModuleInit, BadRequestException, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { RuleSet } from '../../entities/rule-set.entity';
import { RuleSetRepository } from './rule-set.repository';
import { validate as dslValidate } from './dsl';
import { APP_CONFIG } from '../config/configuration';
import { AppConfig } from '../config/configuration';
import { Inject } from '@nestjs/common';
import { assertAiWasteValidationPolicy } from './ai-waste-validation-policy';

export const RULE_CODES = ['va_rules', 'waste_triggers', 'ecrsa_map', 'redline_keywords', 'benefit_params', 'motion_standard', 'motion_economy', 'cycle_sample_policy', 'ai_waste_validation'] as const;

/** 规则文件路径解析：benefit_params 位于 config/（MVP 资产位置），其余在 config/rules/ */
function ruleFilePath(rulesDir: string, code: string): string {
  return code === 'benefit_params'
    ? join(rulesDir, '..', FILE_NAMES[code])
    : join(rulesDir, FILE_NAMES[code]);
}

/** 规则文件名清单（RV1.0 资产；motion_standard=公司动作分解标准 v3.16 起） */
const FILE_NAMES: Record<string, string> = {
  va_rules: 'va_rules.json',
  waste_triggers: 'waste_triggers.json',
  ecrsa_map: 'ecrsa_map.json',
  redline_keywords: 'redline_keywords.json',
  benefit_params: 'benefit_params.json',
  motion_standard: 'motion_standard.json',
  motion_economy: 'motion_economy.json',
  cycle_sample_policy: 'cycle_sample_policy.json',
  ai_waste_validation: 'ai_waste_validation.json',
};

interface RuleEntry { json: any; raw: string; version: string; source: 'db' | 'file' }

/** 版本号格式：RV3.1 / MS1.1 语义化（发布治理见 publish：格式非法 400、撞车自动顺延） */
const VERSION_RE = /^[A-Z]{1,4}\d+\.\d+$/;
const RULE_CACHE_REFRESH_INTERVAL_MS = 5_000;

/**
 * 规则服务：双源加载（DB 优先 → 文件兜底），启动自检 fail-fast（延续 MVP 纪律）。
 * 加载时序：onModuleInit → preloadFromDb（DB→dbCache）→ loadAll（内存缓存+自检）。
 * 发布/回滚 → invalidate。
 */
@Injectable()
export class RulesService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Rules');
  private cache = new Map<string, RuleEntry>();
  private dbCache = new Map<string, RuleEntry>();
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private refreshInFlight: Promise<void> | null = null;
  private cacheRevision = 0;
  private lastRefreshError: string | null = null;

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.preloadFromDb();
    await this.loadAll();
    this.refreshTimer = setInterval(() => {
      void this.refreshFromDb().catch((error: unknown) => this.reportRefreshFailure(error));
    }, RULE_CACHE_REFRESH_INTERVAL_MS);
    this.refreshTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    this.refreshTimer = null;
  }

  /** DB 预载（失败不阻塞，回退文件源） */
  async preloadFromDb(): Promise<void> {
    try {
      await this.refreshFromDb();
      this.log.log(`DB 规则预载 ${this.dbCache.size} 组`);
    } catch (error) {
      this.reportRefreshFailure(error);
    }
  }

  /** 同步其他 API 实例发布的规则，失败时保留最近一次有效缓存。 */
  async refreshFromDb(): Promise<void> {
    if (this.refreshInFlight) return this.refreshInFlight;
    const refresh = this.reloadDbCache();
    this.refreshInFlight = refresh;
    try {
      await refresh;
      this.lastRefreshError = null;
    } catch (error) {
      this.reportRefreshFailure(error);
      throw error;
    } finally {
      if (this.refreshInFlight === refresh) this.refreshInFlight = null;
    }
  }

  private async reloadDbCache(): Promise<void> {
    const revision = this.cacheRevision;
    const repo = this.ds.getRepository(RuleSet);
    const rows = (await repo.find({ where: { is_active: 1 } })) as RuleSet[];
    if (revision !== this.cacheRevision) return;

    const nextCache = new Map<string, RuleEntry>();
    for (const row of rows) {
      if (nextCache.has(row.code)) {
        throw new Error(`数据库规则集 ${row.code} 存在多个活动版本`);
      }
      const raw = row.content;
      nextCache.set(row.code, {
        json: JSON.parse(raw),
        raw,
        version: row.version,
        source: 'db',
      });
    }

    const changed: string[] = [];
    const codes = new Set([...this.dbCache.keys(), ...nextCache.keys()]);
    for (const code of codes) {
      const previous = this.dbCache.get(code);
      const next = nextCache.get(code);
      if (previous?.version !== next?.version || previous?.raw !== next?.raw) {
        this.cache.delete(code);
        changed.push(code);
      }
    }
    this.dbCache = nextCache;
    if (changed.length > 0) this.log.log(`DB 规则缓存同步完成：${changed.join(', ')}`);
  }

  private reportRefreshFailure(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    if (message === this.lastRefreshError) return;
    this.lastRefreshError = message;
    this.log.warn(`DB 规则缓存刷新失败，保留最近一次缓存：${message}`);
  }

  /** 启动自检：全部规则可加载 + DSL 表达式全部可编译，否则拒绝启动 */
  async loadAll(): Promise<void> {
    this.cache.clear();
    for (const code of RULE_CODES) {
      this.getActive(code); // 触发加载与校验
    }
    this.log.log(`规则自检通过（${this.cache.size} 组）`);
  }

  /** 取生效规则（同步读缓存；未加载则立即从文件加载） */
  getActive(code: string): RuleEntry {
    const hit = this.cache.get(code);
    if (hit) return hit;
    let entry = this.dbCache.get(code) ?? null;
    if (!entry) {
      const file = ruleFilePath(this.cfg.rulesDir, code);
      if (!existsSync(file)) throw new Error(`规则缺失：DB 与文件均无 ${code}（期望 ${file}）`);
      const raw = readFileSync(file, 'utf-8');
      const json = JSON.parse(raw);
      entry = { json, raw, version: json.rv ?? 'RV1.0', source: 'file' };
    }
    this.selfCheck(code, entry.json);
    this.cache.set(code, entry);
    return entry;
  }

  /**
   * 发布新版本（原子事务：旧 active 置 0 + 插新行 + 刷新缓存；可回滚）。
   *
   * v3.19 版本号治理（用户反馈「版本区域一长串版本号」的规则侧根因）：
   * ① rv 须符合语义化格式（RV3.1 / MS1.1），否则 400——防止 'X' 这类无意义版本号入库；
   * ② 同 code 版本号不得重复：此前 rv 靠人工递增、不递增也不报错，收益参数已堆积
   *    56 条同名 RV1.0，版本历史彻底失真。撞车时**自动顺延次版本号**（RV1.0→RV1.1），
   *    实际发布版本随响应返回（bumped=true），调用方据此提示，避免"发了 MS1.1 实际是 MS1.2"的隐瞒。
   */
  async publish(code: string, content: any, operator: string): Promise<{ rule_set_id: string; version: string; bumped: boolean }> {
    this.validateContent(code, content);
    const requested = typeof content?.rv === 'string' && content.rv.trim() ? content.rv.trim() : null;
    if (requested !== null && !VERSION_RE.test(requested)) {
      throw new BadRequestException(`版本号格式应为「字母+数字.数字」（如 RV3.1 / MS1.1），当前为「${requested}」`);
    }

    const repo = new RuleSetRepository(this.ds);
    const rows = (await this.ds.getRepository(RuleSet).find({ where: { code } as any, select: ['version'] as any })) as any[];
    const used = new Set(rows.map((r) => String(r.version)));
    let version = requested ?? 'RV1.0';
    let bumped = false;
    if (used.has(version)) {
      const m = /^([A-Z]{1,4})(\d+)\.(\d+)$/.exec(version);
      if (m) {
        let minor = Number(m[3]) + 1;
        while (used.has(`${m[1]}${m[2]}.${minor}`)) minor += 1;
        version = `${m[1]}${m[2]}.${minor}`;
      } else {
        version = `${version}.2`;
      }
      bumped = true;
    }
    const finalContent = { ...content, rv: version };
    const id = await repo.transaction(async (mgr) => {
      await mgr.update(RuleSet, { code, is_active: 1 } as any, { is_active: 0 } as any);
      const row: any = mgr.create(RuleSet, {
        rule_set_id: `rs_${code}_${Date.now()}`,
        code,
        version,
        content: JSON.stringify(finalContent),
        is_active: 1,
        created_by: operator,
      } as any);
      await mgr.save(row);
      return row.rule_set_id;
    });
    this.cacheRevision += 1;
    // 关键：把新版本同步进 DB 缓存——否则 getActive 回退文件源，发布不生效
    this.dbCache.set(code, { json: finalContent, raw: JSON.stringify(finalContent), version, source: 'db' });
    this.cache.delete(code);
    return { rule_set_id: id, version, bumped };
  }

  validateContent(code: string, content: unknown): void {
    if (!(RULE_CODES as readonly string[]).includes(code)) {
      throw new BadRequestException(`未知规则集：${code}`);
    }
    if (!content || typeof content !== 'object' || Array.isArray(content)) {
      throw new BadRequestException(`${code} 规则内容必须是 JSON 对象`);
    }
    try {
      this.selfCheck(code, content);
    } catch (error) {
      throw new BadRequestException((error as Error).message);
    }
  }

  /** 当前生效规则快照（供 GET /api/rules） */
  snapshot(): Record<string, { version: string; source: string }> {
    const out: Record<string, any> = {};
    for (const code of RULE_CODES) {
      const e = this.getActive(code);
      out[code] = { version: e.version, source: e.source };
    }
    return out;
  }

  /** 规则集列表（含历史版本，供管理页） */
  async listAll(): Promise<Pick<RuleSet, 'rule_set_id' | 'code' | 'version' | 'is_active' | 'created_by' | 'created_at'>[]> {
    const repo = this.ds.getRepository(RuleSet);
    const rows = (await repo.find({ order: { created_at: 'DESC' } as any })) as any[];
    return rows.map((r) => ({
      rule_set_id: r.rule_set_id, code: r.code, version: r.version,
      is_active: r.is_active, created_by: r.created_by, created_at: r.created_at,
    }));
  }

  /** 读取历史规则的完整内容，供审计与受控回滚。 */
  async versionContent(ruleSetId: string): Promise<{ rule_set_id: string; code: string; version: string; content: any }> {
    const row = await this.ds.getRepository(RuleSet).findOne({ where: { rule_set_id: ruleSetId } as any });
    if (!row) throw new NotFoundException(`规则版本 ${ruleSetId} 不存在`);
    let content: unknown;
    try {
      content = JSON.parse(row.content);
    } catch {
      throw new BadRequestException(`规则版本 ${ruleSetId} 内容不是有效 JSON，不能读取或回滚`);
    }
    this.validateContent(row.code, content);
    return { rule_set_id: row.rule_set_id, code: row.code, version: row.version, content };
  }

  /** 回滚通过“重新发布历史内容”实现，保留完整版本与操作人审计记录。 */
  async rollback(ruleSetId: string, operator: string): Promise<{ rule_set_id: string; code: string; version: string; bumped: boolean }> {
    const previous = await this.versionContent(ruleSetId);
    const published = await this.publish(previous.code, previous.content, operator);
    return { ...published, code: previous.code };
  }

  /** 供 seed：DB 无记录时从文件灌入 */
  async seedFromFilesIfEmpty(): Promise<number> {
    const repo = this.ds.getRepository(RuleSet);
    let n = 0;
    for (const code of RULE_CODES) {
      const cnt = await repo.countBy({ code } as any);
      if (cnt > 0) continue;
      const file = ruleFilePath(this.cfg.rulesDir, code);
      if (!existsSync(file)) continue;
      const raw = readFileSync(file, 'utf-8');
      const json = JSON.parse(raw);
      await repo.save(repo.create({
        rule_set_id: `rs_${code}_seed`,
        code,
        version: json.rv ?? 'RV1.0',
        content: raw,
        is_active: 1,
        created_by: 'seed',
      } as any));
      n++;
    }
    return n;
  }

  /** 自检：va_rules 必须 10 类要素；所有条件表达式可编译 */
  private selfCheck(code: string, json: any): void {
    if (code === 'va_rules') {
      const rules = json?.types ?? json?.rules ?? json?.va_rules ?? [];
      const types = rules.map((r: any) => r.type);
      if (types.length < 10) throw new Error(`va_rules 自检失败：要素类型不足 10 类（实际 ${types.length}）`);
      for (const r of rules) {
        for (const ex of r.exceptions ?? []) if (ex.when) dslValidate(ex.when);
      }
    }
    if (code === 'waste_triggers') {
      for (const t of json.triggers ?? json.wastes ?? []) {
        if (t.when) dslValidate(t.when);
        if (t.agg_when) dslValidate(t.agg_when);
        for (const f of t.filter ?? []) if (typeof f === 'string') dslValidate(f);
      }
    }
    if (json.rv && typeof json.rv !== 'string') throw new Error(`${code}: rv 必须为字符串`);
    if (code === 'motion_economy') {
      const list = json.principles ?? [];
      if (list.length < 10) throw new Error(`motion_economy 自检失败：原则不足 10 条（实际 ${list.length}）`);
      const codes = new Set<string>();
      for (const p of list) {
        if (!/^ME\d{1,2}$/.test(String(p.code ?? ''))) throw new Error(`motion_economy 自检失败：非法编码 ${p.code}`);
        if (codes.has(String(p.code))) throw new Error(`motion_economy 自检失败：编码重复 ${p.code}`);
        codes.add(String(p.code));
        if (!Array.isArray(p.keywords)) throw new Error(`motion_economy 自检失败：${p.code} 缺少 keywords`);
      }
    }
    if (code === 'cycle_sample_policy') {
      const minCycles = Number(json?.min_cycles);
      const cvThreshold = Number(json?.cv_threshold);
      const highCvMinCycles = Number(json?.high_cv_min_cycles);
      if (!Number.isInteger(minCycles) || minCycles < 1) {
        throw new Error('cycle_sample_policy 自检失败：min_cycles 必须为正整数');
      }
      if (!Number.isFinite(cvThreshold) || cvThreshold < 0) {
        throw new Error('cycle_sample_policy 自检失败：cv_threshold 必须为非负数');
      }
      if (!Number.isInteger(highCvMinCycles) || highCvMinCycles < minCycles) {
        throw new Error('cycle_sample_policy 自检失败：high_cv_min_cycles 必须是大于等于 min_cycles 的整数');
      }
      if (json?.cv_method !== 'sample_std_dev_over_mean'
        || json?.override_authority !== 'task_owner_or_admin'
        || json?.allow_override !== true) {
        throw new Error('cycle_sample_policy 自检失败：CV 方法、覆盖权限或覆盖开关非法');
      }
    }
    if (code === 'ai_waste_validation') {
      assertAiWasteValidationPolicy(json);
    }
  }
}
