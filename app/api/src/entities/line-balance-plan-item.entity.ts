import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';

export type PlanTimeCategory = 'work' | 'machine' | 'walk' | 'wait';
export type PlanWaitMode = 'must_attend' | 'free_to_leave';

@Entity({ name: 't_line_balance_plan_item' })
@Index('idx_line_balance_plan_item_station_order', ['tenant_id', 'plan_id', 'station_id', 'station_order'])
@Index('idx_line_balance_plan_item_op_order', ['tenant_id', 'plan_id', 'op_code', 'op_order'])
export class LineBalancePlanItem {
  @PrimaryColumn({ length: 36 }) item_id: string;
  @Column({ length: 32 }) tenant_id: string;
  @Column({ length: 36 }) plan_id: string;
  @Column({ length: 96, nullable: true }) source_element_id: string | null;
  @Column({ length: 36, nullable: true }) source_segment_id: string | null;
  @Column({ type: 'int', nullable: true }) source_seq: number | null;
  /** 显式优先图节点（`t_line_balance_route_node.node_id`）；存量行 NULL，按 source_element_id 反查 */
  @Column({ length: 36, nullable: true }) route_node_id: string | null;
  @Column({ length: 160 }) description: string;
  @Column({ length: 32 }) station_id: string;
  @Column({ length: 64 }) station_code_snapshot: string;
  @Column({ length: 64 }) station_name_snapshot: string;
  @Column({ length: 16 }) op_code: string;
  @Column({ length: 16, nullable: true }) time_category: PlanTimeCategory | null;
  @Column({ type: 'decimal', precision: 10, scale: 2 }) source_std_time_s: number;
  @Column({ type: 'decimal', precision: 10, scale: 2 }) standard_time_s: number;
  @Column({ length: 12, default: 'cycle' }) activity_kind: 'cycle' | 'periodic';
  @Column({ type: 'decimal', precision: 10, scale: 2, default: 1 }) frequency_qty: number;
  @Column({ length: 8, default: 'piece' }) frequency_unit: 'piece' | 'cycle';
  @Column({ type: 'int' }) station_order: number;
  @Column({ type: 'int' }) op_order: number;
  @Column({ length: 36, nullable: true }) parallel_group: string | null;
  @Column({ length: 16, nullable: true }) wait_mode: PlanWaitMode | null;
  @Column({ length: 32, nullable: true }) walk_from_station_id: string | null;
  @Column({ length: 32, nullable: true }) walk_to_station_id: string | null;
  @Column({ type: 'int', default: 0 }) operator_required: number;
  @CreateDateColumn() created_at: Date;
}
