import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm';

/**
 * 显式工艺路线优先图：工序节点。
 * 与 `migrate.ts` 的 DDL、`deploy/sql/manual/2026-12-20-line-balance-route-graph.sql` 严格对齐。
 * `anchor=1` 表示该节点作业不得离开来源工位（`plan-constraints.ts::validateRouteOrder`）。
 */
@Entity({ name: 't_line_balance_route_node' })
@Index('idx_line_balance_route_node_task', ['tenant_id', 'task_id', 'stage_no'])
export class LineBalanceRouteNode {
  @PrimaryColumn({ length: 36 }) node_id: string;
  @Column({ length: 32 }) tenant_id: string;
  @Column({ length: 32 }) task_id: string;
  @Column({ type: 'int' }) stage_no: number;
  @Column({ length: 128 }) name: string;
  @Column({ type: 'int', default: 0 }) anchor: number;
  @Column({ length: 96, nullable: true }) source_element_id: string | null;
  @Column({ length: 512, nullable: true }) note: string | null;
  @CreateDateColumn() created_at: Date;
  @UpdateDateColumn() updated_at: Date;
}
