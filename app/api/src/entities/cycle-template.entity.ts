import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

@Entity({ name: 't_cycle_template' })
export class CycleTemplate {
  @PrimaryColumn({ length: 36 }) cycle_template_id: string;
  @Column({ length: 32 }) tenant_id: string;
  @Column({ length: 32 }) task_id: string;
  @Column({ length: 32 }) station_id: string;
  @Column({ type: 'int' }) source_bol_version: number;
  @Column({ length: 36, nullable: true }) segment_id: string | null;
  @Column({ length: 128 }) template_name: string;
  @Column({ length: 16, default: 'normal' }) template_kind: string;
  @Column({ type: 'int', default: 1 }) revision: number;
  @Column({ type: 'int', default: 1 }) is_active: number;
  @Column({ length: 32 }) created_by: string;
  @CreateDateColumn() created_at: Date;
}
