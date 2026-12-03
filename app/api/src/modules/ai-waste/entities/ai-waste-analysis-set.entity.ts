import { Entity, PrimaryColumn, Column, CreateDateColumn, UpdateDateColumn, Index, ManyToOne, JoinColumn } from 'typeorm';
import { Station } from '../../../entities/station.entity';

@Entity({ name: 't_ai_waste_analysis_set' })
@Index('UQ_ai_waste_analysis_set_active_scope', ['active_scope_key'], { unique: true, where: 'active_scope_key IS NOT NULL' })
@Index('idx_ai_waste_analysis_set_scope', ['tenant_id', 'task_id', 'station_id', 'element_source', 'version', 'status'])
export class AiWasteAnalysisSet {
  @PrimaryColumn({ length: 36 }) set_id: string;

  @Column({ length: 32, default: 'DEFAULT' }) tenant_id: string;
  @Column({ length: 32, nullable: true }) task_id: string | null;
  @ManyToOne(() => Station) @JoinColumn({ name: 'station_id' }) station: Station;
  @Column({ length: 32 }) station_id: string;
  @Column({ type: 'int' }) version: number;
  @Column({ length: 16 }) element_source: string;
  @Column({ length: 128, default: '浪费问题识别清单' }) title: string;
  @Column({ length: 16, default: 'open' }) status: 'open' | 'finalized';
  @Column({ length: 256, nullable: true }) active_scope_key: string | null;
  @Column({ length: 32 }) created_by: string;
  @Column({ length: 32, nullable: true }) finalized_by: string | null;
  @Column({ type: 'datetime', nullable: true }) finalized_at: Date | null;
  @CreateDateColumn() created_at: Date;
  @UpdateDateColumn() updated_at: Date;
}
