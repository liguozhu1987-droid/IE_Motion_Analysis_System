import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm';

@Entity({ name: 't_decomposition_segment' })
@Index('idx_decomposition_segment_scope', ['tenant_id', 'task_id', 'station_id', 'bol_version', 'segment_no'])
@Index('idx_decomposition_segment_version', ['tenant_id', 'task_id', 'station_id', 'bol_version'])
export class DecompositionSegment {
  @PrimaryColumn({ length: 36 }) segment_id: string;
  @Column({ length: 32 }) tenant_id: string;
  @Column({ length: 32 }) task_id: string;
  @Column({ length: 32 }) station_id: string;
  @Column({ type: 'int' }) bol_version: number;
  @Column({ type: 'int' }) segment_no: number;
  @Column({ length: 128 }) segment_name: string;
  @Column({ length: 16, default: 'per_piece' }) segment_kind: 'per_piece' | 'per_batch';
  @Column({ length: 64, nullable: true }) video_id: string | null;
  @Column({ type: 'int', default: 1 }) is_required: number;
  @Column({ type: 'int', default: 1 }) include_in_ct: number;
  @Column({ type: 'int', default: 1 }) is_active: number;
  @Column({ length: 32 }) created_by: string;
  @CreateDateColumn() created_at: Date;
  @UpdateDateColumn() updated_at: Date;
}
