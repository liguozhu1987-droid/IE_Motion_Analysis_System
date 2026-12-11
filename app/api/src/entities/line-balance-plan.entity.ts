import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm';

@Entity({ name: 't_line_balance_plan' })
@Index('idx_line_balance_plan_task_status', ['tenant_id', 'task_id', 'status'])
export class LineBalancePlan {
  @PrimaryColumn({ length: 36 }) plan_id: string;
  @Column({ length: 32 }) tenant_id: string;
  @Column({ length: 32 }) task_id: string;
  @Column({ length: 128 }) plan_name: string;
  @Column({ length: 16, default: 'draft' }) status: 'draft' | 'in_review' | 'published' | 'superseded';
  @Column({ type: 'int', default: 1 }) version_no: number;
  @Column({ length: 36, nullable: true }) parent_plan_id: string | null;
  @Column({ length: 64 }) source_fingerprint: string;
  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true }) takt_s: number | null;
  @Column({ length: 32 }) created_by_user_id: string;
  @Column({ length: 32, nullable: true }) submitted_by_user_id: string | null;
  @Column({ type: 'datetime', nullable: true }) submitted_at: Date | null;
  @Column({ length: 32, nullable: true }) published_by_user_id: string | null;
  @Column({ type: 'datetime', nullable: true }) published_at: Date | null;
  @Column({ length: 512, nullable: true }) review_note: string | null;
  @CreateDateColumn() created_at: Date;
  @UpdateDateColumn() updated_at: Date;
}
