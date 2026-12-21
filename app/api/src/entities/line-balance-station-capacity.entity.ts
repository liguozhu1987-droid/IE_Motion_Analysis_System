import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm';

/**
 * 工位产能/设备/夹具约束（资源层校验的落地口径）。
 * 与 `migrate.ts` 的 DDL、`deploy/sql/manual/2026-12-20-line-balance-route-graph.sql` 严格对齐。
 */
@Entity({ name: 't_line_balance_station_capacity' })
@Index('idx_line_balance_station_capacity_station', ['tenant_id', 'task_id', 'station_id'])
export class LineBalanceStationCapacity {
  @PrimaryColumn({ length: 36 }) capacity_id: string;
  @Column({ length: 32 }) tenant_id: string;
  @Column({ length: 32 }) task_id: string;
  @Column({ length: 32 }) station_id: string;
  @Column({ length: 64, nullable: true }) device_code: string | null;
  @Column({ length: 64, nullable: true }) fixture_code: string | null;
  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true }) capacity_qty: number | null;
  @Column({ length: 16, nullable: true }) capacity_unit: string | null;
  @Column({ type: 'int', nullable: true }) max_parallel_ops: number | null;
  @Column({ length: 512, nullable: true }) note: string | null;
  @CreateDateColumn() created_at: Date;
  @UpdateDateColumn() updated_at: Date;
}
