import { Entity, PrimaryColumn, Column, CreateDateColumn, Index } from 'typeorm';

@Entity({ name: 't_task_member' })
@Index('idx_task_member_tenant_user_status', ['tenant_id', 'user_id', 'status'])
export class TaskMember {
  @PrimaryColumn({ length: 32 }) task_id: string;
  @PrimaryColumn({ length: 32 }) user_id: string;
  @Column({ length: 32, default: 'DEFAULT' }) tenant_id: string;
  @Column({ length: 16, default: 'viewer' }) member_role: string;
  @Column({ length: 16, default: 'active' }) status: string;
  @Column({ length: 32 }) added_by: string;
  @CreateDateColumn() created_at: Date;
  @Column({ type: 'datetime', nullable: true }) removed_at: Date | null;
  @Column({ length: 32, nullable: true }) removed_by: string | null;
}
