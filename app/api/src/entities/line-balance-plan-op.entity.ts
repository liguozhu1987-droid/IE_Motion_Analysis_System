import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';

@Entity({ name: 't_line_balance_plan_op' })
@Index('idx_line_balance_plan_op_order', ['tenant_id', 'plan_id', 'seq_no'])
export class LineBalancePlanOp {
  @PrimaryColumn({ length: 36 }) op_id: string;
  @Column({ length: 32 }) tenant_id: string;
  @Column({ length: 36 }) plan_id: string;
  @Column({ length: 16 }) op_code: string;
  @Column({ type: 'int' }) seq_no: number;
  @Column({ length: 64, nullable: true }) label: string | null;
  @CreateDateColumn() created_at: Date;
}
