import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

@Entity({ name: 't_cycle_observation' })
export class CycleObservation {
  @PrimaryColumn({ length: 36 }) cycle_id: string;
  @Column({ length: 32 }) tenant_id: string;
  @Column({ length: 32 }) task_id: string;
  @Column({ length: 32 }) station_id: string;
  @Column({ type: 'int' }) bol_version: number;
  @Column({ type: 'int' }) cycle_no: number;
  @Column({ type: 'int', default: 1 }) good_qty: number;
  @Column({ type: 'int' }) start_ms: number;
  @Column({ type: 'int' }) end_ms: number;
  @Column({ length: 16, default: 'normal' }) status: string;
  @Column({ type: 'int', default: 1 }) include_in_stats: number;
  @Column({ length: 256, nullable: true }) reason: string | null;
  @Column({ length: 36, nullable: true }) segment_id: string | null;
  @Column({ length: 36, nullable: true }) composite_sample_id: string | null;
  @Column({ length: 36, nullable: true }) cycle_template_id: string | null;
  @Column({ length: 32 }) created_by: string;
  @CreateDateColumn() created_at: Date;
}
