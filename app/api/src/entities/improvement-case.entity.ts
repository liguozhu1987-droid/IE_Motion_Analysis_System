import { Entity, PrimaryColumn, Column, CreateDateColumn, UpdateDateColumn, Index } from 'typeorm';

/**
 * 改善闭环 Case（阶段 1 · 统一机会与决策载体）。
 *
 * 一条 Case = 「某个来源线的某个要素集合 → 某条浪费 → 5W1H → 某条措施 → 人工决策」。
 * 核心纪律：
 *  - 全链路溯源：tenant / task / station / bol_version / element_source / producer / source_ref；
 *  - 数字服务端算：est_save_s / priority / annual_yuan / effect_* 不接受 LLM 产出；
 *  - 决策与执行分离：本表记 pending/accepted/rejected/ignored，执行状态在 t_improvement 跟踪；
 *  - 拒绝必须可汇总：reject_code ∈ R1–R8，reject_reason 为说明。
 *
 * 表：t_improvement_case（白名单 34 → 35；见 CLAUDE.md §1.2 与 migrate.ts）。
 */
@Entity({ name: 't_improvement_case' })
@Index('idx_case_station_status', ['tenant_id', 'station_id', 'status'])
@Index('idx_case_task_status', ['tenant_id', 'task_id', 'status'])
@Index('idx_case_source_version', ['tenant_id', 'station_id', 'element_source', 'bol_version'])
@Index('UQ_case_source_ref', ['tenant_id', 'producer', 'source_ref', 'bol_version'], { unique: true, where: 'source_ref IS NOT NULL' })
export class ImprovementCase {
  @PrimaryColumn({ length: 36 }) case_id: string;

  @Column({ length: 32, default: 'DEFAULT' }) tenant_id: string;
  /** 分解任务；legacy 兼容模式为 NULL */
  @Column({ length: 32, nullable: true }) task_id: string | null;
  @Column({ length: 32 }) station_id: string;
  @Column({ length: 32 }) line_id: string;
  @Column({ type: 'int' }) bol_version: number;
  /** manual | ai_assisted；mixed 不允许进入新 Case */
  @Column({ length: 16 }) element_source: string;
  /** rule | ai_suggest | ai_waste | manual */
  @Column({ length: 16 }) producer: string;
  /** 生产者明细主键：规则 mapping id / suggestion_id / issue_id / 人工条目 id */
  @Column({ length: 64, nullable: true }) source_ref: string | null;
  /** 生成时规则版本快照（va/waste/ecrsa/motion_standard） */
  @Column({ length: 128, nullable: true }) rule_versions: string | null;
  @Column({ length: 16, nullable: true }) prompt_version: string | null;

  // ───────── 分析依据 ─────────
  /** JSON string[]：element_id 列表 */
  @Column({ type: 'text', nullable: true }) element_ids: string | null;
  /** JSON number[]：seq 列表（便于按要素序号回查） */
  @Column({ type: 'text', nullable: true }) element_seqs: string | null;
  /** JSON {element_id: VA|RNVA|NVA} */
  @Column({ type: 'text', nullable: true }) va_classes: string | null;
  @Column({ length: 32, nullable: true }) waste_type: string | null;
  @Column({ length: 360, nullable: true }) waste_evidence: string | null;
  /** 规则浪费触发器 id，逗号分隔（WT01,WT02） */
  @Column({ length: 128, nullable: true }) trigger_ids: string | null;

  // ───────── 5W1H（JSON：what/why/where/when/who/how/how_much） ─────────
  @Column({ type: 'text', nullable: true }) five_w: string | null;

  // ───────── 措施 ─────────
  @Column({ length: 4, nullable: true }) ecrs: string | null; // E|C|R|S
  /** 动作经济原则编码，逗号分隔（ME1,ME6） */
  @Column({ length: 64, nullable: true }) motion_economy: string | null;
  @Column({ length: 256 }) measure: string;
  @Column({ type: 'decimal', precision: 10, scale: 2, default: 0 }) est_save_s: number;
  /** 批内归一化优先级 0–100（由统一 ScoringService 计算；单条创建为 0，批量生成时回填） */
  @Column({ type: 'int', default: 0 }) priority: number;
  @Column({ length: 4, nullable: true }) tier: string | null; // P1|P2|P3
  @Column({ type: 'int', default: 1 }) difficulty: number;
  @Column({ length: 128, nullable: true }) risk_flags: string | null;
  @Column({ type: 'text', nullable: true }) validation_trace: string | null;
  /** 评分模型版本（SCORE-V1…），避免跨模型混排 */
  @Column({ length: 16, nullable: true }) scoring_model: string | null;

  // ───────── 人工决策 ─────────
  @Column({ length: 16, default: 'pending' }) status: string;
  @Column({ length: 32, nullable: true }) reviewed_by: string | null;
  @Column({ type: 'datetime', nullable: true }) reviewed_at: Date | null;
  /** R1–R8（其他生产者）/ AW1–AW8（AI 浪费识别）；拒绝必填 */
  @Column({ length: 4, nullable: true }) reject_code: string | null;
  @Column({ length: 256, nullable: true }) reject_reason: string | null;
  @Column({ length: 256, nullable: true }) decision_reason: string | null;

  // ───────── 实施与效果 ─────────
  /** 采纳后生成/关联的 t_improvement 主键 */
  @Column({ length: 36, nullable: true }) imp_id: string | null;
  @Column({ length: 32, nullable: true }) owner: string | null;
  @Column({ type: 'datetime', nullable: true }) due: Date | null;
  @Column({ length: 256, nullable: true }) actual_measure: string | null;
  @Column({ type: 'datetime', nullable: true }) actual_completed_at: Date | null;
  /** 用户回填的实际节省秒数（与 est_save_s 并存） */
  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true }) actual_save_s: number | null;
  /** 人工实绩确认或版本复测验证；结合 after_ct 是否为空区分确认类型 */
  @Column({ length: 32, nullable: true }) verified_by: string | null;
  @Column({ type: 'datetime', nullable: true }) verified_at: Date | null;
  /** 复测前后 CT（系统回填） */
  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true }) before_ct: number | null;
  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true }) after_ct: number | null;
  /** 产线改善对比中的人工确认后版号与要素映射快照；不代表 Case 节省可累加到工位净 ΔCT */
  @Column({ type: 'int', nullable: true }) after_bol_version: number | null;
  @Column({ type: 'text', nullable: true }) element_mapping_json: string | null;
  @Column({ length: 32, nullable: true }) attribution_confirmed_by: string | null;
  @Column({ type: 'datetime', nullable: true }) attribution_confirmed_at: Date | null;
  /** actual_save_s - est_save_s */
  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true }) effect_gap: number | null;
  /** actual_save_s / est_save_s */
  @Column({ type: 'decimal', precision: 10, scale: 4, nullable: true }) effect_ratio: number | null;

  @CreateDateColumn() created_at: Date;
  @UpdateDateColumn() updated_at: Date;
}