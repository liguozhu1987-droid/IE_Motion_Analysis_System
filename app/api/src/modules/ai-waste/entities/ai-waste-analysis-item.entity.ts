import { Entity, PrimaryColumn, Column, CreateDateColumn, UpdateDateColumn, Index, ManyToOne, JoinColumn } from 'typeorm';
import { AiWasteBatch } from './ai-waste-batch.entity';
import { AiWasteAnalysisSet } from './ai-waste-analysis-set.entity';

@Entity({ name: 't_ai_waste_analysis_item' })
@Index('UQ_ai_waste_analysis_item_source', ['set_id', 'source_type', 'source_id'], { unique: true })
@Index('idx_ai_waste_analysis_item_set_status', ['set_id', 'status', 'created_at'])
@Index('idx_ai_waste_analysis_item_batch', ['batch_id'])
export class AiWasteAnalysisItem {
  @PrimaryColumn({ length: 36 }) item_id: string;
  @ManyToOne(() => AiWasteAnalysisSet, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'set_id' }) analysis_set: AiWasteAnalysisSet;
  @Column({ length: 36 }) set_id: string;
  @Column({ length: 32, default: 'DEFAULT' }) tenant_id: string;
  @ManyToOne(() => AiWasteBatch) @JoinColumn({ name: 'batch_id' }) batch: AiWasteBatch;
  @Column({ length: 36 }) batch_id: string;
  @Column({ length: 16 }) source_type: 'finding' | 'issue';
  @Column({ length: 36 }) source_id: string;
  @Column({ length: 16 }) status: 'included' | 'excluded' | 'merged';
  @ManyToOne(() => AiWasteAnalysisItem) @JoinColumn({ name: 'canonical_item_id' }) canonical_item: AiWasteAnalysisItem | null;
  @Column({ length: 36, nullable: true }) canonical_item_id: string | null;
  @Column({ type: 'text', nullable: true }) snapshot_json: string | null;
  @Column({ length: 32 }) decision_by: string;
  @Column({ type: 'datetime' }) decision_at: Date;
  @Column({ length: 256, nullable: true }) decision_note: string | null;
  @CreateDateColumn() created_at: Date;
  @UpdateDateColumn() updated_at: Date;
}
