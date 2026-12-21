import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';

/**
 * 显式工艺路线优先图：前置边（`from_node_id` 必须先于 `to_node_id`）。
 * 与 `migrate.ts` 的 DDL、`deploy/sql/manual/2026-12-20-line-balance-route-graph.sql` 严格对齐。
 * 自环与端点缺失的边由 `plan-constraints.ts::normalizeRouteGraph()` 在读入时丢弃。
 */
@Entity({ name: 't_line_balance_route_edge' })
@Index('idx_line_balance_route_edge_task', ['tenant_id', 'task_id'])
export class LineBalanceRouteEdge {
  @PrimaryColumn({ length: 36 }) edge_id: string;
  @Column({ length: 32 }) tenant_id: string;
  @Column({ length: 32 }) task_id: string;
  @Column({ length: 36 }) from_node_id: string;
  @Column({ length: 36 }) to_node_id: string;
  @Column({ length: 16, default: 'hard' }) kind: 'hard' | 'soft';
  @CreateDateColumn() created_at: Date;
}
