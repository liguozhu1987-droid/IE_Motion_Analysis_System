import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm';

const longTextColumn = process.env.DB_TYPE === 'sqlite'
  ? { type: 'text' as const }
  : { type: 'nvarchar' as const, length: 'MAX' };

@Entity({ name: 't_system_feedback' })
@Index('idx_system_feedback_tenant_status_time', ['tenant_id', 'status', 'created_at'])
@Index('idx_system_feedback_submitter_time', ['tenant_id', 'created_by_user_id', 'created_at'])
export class SystemFeedback {
  @PrimaryColumn({ length: 36 }) feedback_id: string;
  @Column({ length: 32 }) tenant_id: string;
  @Column({ length: 32 }) created_by_user_id: string;
  @Column({ length: 64 }) created_by_username: string;
  @Column({ length: 64 }) created_by_display_name: string;
  @Column({ length: 16 }) category: string;
  @Column({ length: 32 }) area: string;
  @Column({ length: 16, default: 'new' }) status: string;
  @Column({ length: 16, default: 'normal' }) priority: string;
  @Column({ length: 16 }) impact: string;
  @Column({ length: 16, default: 'unknown' }) frequency: string;
  @Column({ length: 160 }) title: string;
  @Column(longTextColumn) description: string;
  @Column({ ...longTextColumn, nullable: true }) reproduction_steps: string | null;
  @Column({ ...longTextColumn, nullable: true }) expected_behavior: string | null;
  @Column({ ...longTextColumn, nullable: true }) actual_behavior: string | null;
  @Column({ length: 32, nullable: true }) route_key: string | null;
  @Column({ length: 512, nullable: true }) browser_info: string | null;
  @Column({ length: 64, nullable: true }) assigned_to: string | null;
  @Column({ ...longTextColumn, nullable: true }) triage_notes: string | null;
  @Column({ ...longTextColumn, nullable: true }) root_cause: string | null;
  @Column({ ...longTextColumn, nullable: true }) resolution: string | null;
  @Column({ ...longTextColumn, nullable: true }) verification: string | null;
  @Column({ length: 64, nullable: true }) fix_version: string | null;
  @CreateDateColumn() created_at: Date;
  @UpdateDateColumn() updated_at: Date;
}
