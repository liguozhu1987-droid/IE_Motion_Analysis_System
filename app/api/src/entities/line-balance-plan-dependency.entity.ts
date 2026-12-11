import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';

@Entity({ name: 't_line_balance_plan_dependency' })
@Index('idx_line_balance_plan_dependency_plan', ['tenant_id', 'plan_id'])
export class LineBalancePlanDependency {
  @PrimaryColumn({ length: 36 }) dependency_id: string;
  @Column({ length: 32 }) tenant_id: string;
  @Column({ length: 36 }) plan_id: string;
  @Column({ length: 36 }) predecessor_item_id: string;
  @Column({ length: 36 }) successor_item_id: string;
  @CreateDateColumn() created_at: Date;
}
